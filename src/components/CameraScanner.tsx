import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  SwitchCamera,
  Upload,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { useObjectDetector } from '../hooks/useObjectDetector';
import type { DetectedObject, VocabularyItem } from '../types/vocab';
import { cropObjectThumbnail, snapshotVideoToCanvas } from '../utils/imageCrop';
import { QuickSaveModal, type QuickSaveDraft } from './QuickSaveModal';
import { lookupDictionaryEntry } from '../data/cocoDictionary';

interface CameraScannerProps {
  onWordSaved: (item: VocabularyItem, mode: 'added' | 'updated') => void;
}

type InputMode = 'camera' | 'upload';

interface MediaLayout {
  offsetX: number;
  offsetY: number;
  renderWidth: number;
  renderHeight: number;
  naturalWidth: number;
  naturalHeight: number;
}

const BOX_COLORS = [
  '#6366f1', // indigo
  '#10b981', // emerald
  '#38bdf8', // sky
  '#f59e0b', // amber
  '#ec4899', // pink
  '#a855f7', // purple
];

export function CameraScanner({ onWordSaved }: CameraScannerProps) {
  const { status: modelStatus, error: modelError, detect, retry } = useObjectDetector();

  const [inputMode, setInputMode] = useState<InputMode>('camera');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [activeCameraLabel, setActiveCameraLabel] = useState<string>('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isFrozen, setIsFrozen] = useState(false);
  const [frozenDataUrl, setFrozenDataUrl] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [minConfidence, setMinConfidence] = useState(0.5);
  const [showControls, setShowControls] = useState(false);
  const [detections, setDetections] = useState<DetectedObject[]>([]);
  const [isScanningPhoto, setIsScanningPhoto] = useState(false);
  const [draft, setDraft] = useState<QuickSaveDraft | null>(null);
  const [mediaLayout, setMediaLayout] = useState<MediaLayout | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stillImgRef = useRef<HTMLImageElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const detectingRef = useRef(false);
  const selectedDeviceIdRef = useRef('');

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (explicitDeviceId?: string) => {
      setCameraError(null);
      stopCamera();

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera API is unavailable in this browser or context (requires HTTPS or localhost). You can still upload any photo to detect objects!'
        );
        return;
      }

      try {
        const deviceToUse = explicitDeviceId ?? selectedDeviceIdRef.current;
        const videoConstraints: MediaTrackConstraints = deviceToUse
          ? { deviceId: { exact: deviceToUse } }
          : { facingMode: { ideal: facingMode } };

        let stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        // Enumerate devices once permission is granted so labels are populated
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
        setCameras(videoInputs);

        let activeTrack = stream.getVideoTracks()[0];
        let trackLabel = activeTrack?.label ?? '';
        let trackDeviceId = activeTrack?.getSettings()?.deviceId ?? '';

        // On Windows laptops with an IR/Windows Hello or virtual camera, auto-switch to a regular RGB webcam
        const looksLikeIrOrVirtual = /\b(ir|infrared|depth|virtual)\b/i.test(trackLabel);
        if (!deviceToUse && looksLikeIrOrVirtual && videoInputs.length > 1) {
          const betterCam = videoInputs.find(
            (d) =>
              d.deviceId !== trackDeviceId &&
              !/\b(ir|infrared|depth|virtual)\b/i.test(d.label)
          );
          if (betterCam) {
            stream.getTracks().forEach((t) => t.stop());
            stream = await navigator.mediaDevices.getUserMedia({
              video: { deviceId: { exact: betterCam.deviceId } },
              audio: false,
            });
            activeTrack = stream.getVideoTracks()[0];
            trackLabel = activeTrack?.label ?? betterCam.label;
            trackDeviceId = activeTrack?.getSettings()?.deviceId ?? betterCam.deviceId;
          }
        }

        setActiveCameraLabel(trackLabel);
        if (trackDeviceId) {
          selectedDeviceIdRef.current = trackDeviceId;
          setSelectedDeviceId(trackDeviceId);
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        setIsFrozen(false);
        setFrozenDataUrl(null);
        frozenCanvasRef.current = null;
      } catch (err) {
        console.error('Camera start failed:', err);
        const message =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Camera permission was denied. Allow camera access in your browser settings, or switch to Upload Photo.'
            : err instanceof DOMException && err.name === 'NotFoundError'
              ? 'No camera was found on this device. Switch to Upload Photo to detect objects from an image.'
              : 'Unable to start the camera. Try selecting a different camera or switching to Upload Photo.';
        setCameraError(message);
      }
    },
    [facingMode, stopCamera]
  );

  // Start camera when entering camera mode
  useEffect(() => {
    if (inputMode === 'camera') {
      startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [inputMode, startCamera, stopCamera]);

  const isSimulatedCamera = /fake|dummy|mock/i.test(activeCameraLabel);

  // Compute object-contain layout rectangle so bounding boxes align precisely
  const updateMediaLayout = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (!cw || !ch) return;

    let nw = 0;
    let nh = 0;

    if (inputMode === 'camera' && !isFrozen && videoRef.current) {
      nw = videoRef.current.videoWidth;
      nh = videoRef.current.videoHeight;
    } else if (stillImgRef.current) {
      nw = stillImgRef.current.naturalWidth;
      nh = stillImgRef.current.naturalHeight;
    }

    if (!nw || !nh) return;

    const containerRatio = cw / ch;
    const mediaRatio = nw / nh;

    let renderWidth = cw;
    let renderHeight = ch;
    let offsetX = 0;
    let offsetY = 0;

    if (mediaRatio > containerRatio) {
      renderWidth = cw;
      renderHeight = cw / mediaRatio;
      offsetY = (ch - renderHeight) / 2;
    } else {
      renderHeight = ch;
      renderWidth = ch * mediaRatio;
      offsetX = (cw - renderWidth) / 2;
    }

    setMediaLayout({
      offsetX,
      offsetY,
      renderWidth,
      renderHeight,
      naturalWidth: nw,
      naturalHeight: nh,
    });
  }, [inputMode, isFrozen]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => updateMediaLayout());
    observer.observe(container);
    return () => observer.disconnect();
  }, [updateMediaLayout]);

  // Real-time throttled detection loop (~5 FPS for smooth UX and low battery)
  useEffect(() => {
    if (
      inputMode !== 'camera' ||
      !cameraActive ||
      isFrozen ||
      modelStatus !== 'ready' ||
      draft !== null
    ) {
      return;
    }

    let cancelled = false;

    const intervalId = window.setInterval(async () => {
      if (cancelled || detectingRef.current) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;

      detectingRef.current = true;
      try {
        updateMediaLayout();
        const found = await detect(video, minConfidence);
        if (!cancelled) {
          setDetections(found);
        }
      } catch (err) {
        console.error('Detection frame error:', err);
      } finally {
        detectingRef.current = false;
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [inputMode, cameraActive, isFrozen, modelStatus, minConfidence, detect, draft, updateMediaLayout]);

  // Re-run detection on uploaded or frozen still image when threshold changes or image loads
  const runStillDetection = useCallback(async () => {
    if (modelStatus !== 'ready') return;
    const source =
      inputMode === 'camera' && isFrozen
        ? frozenCanvasRef.current
        : stillImgRef.current;

    if (!source) return;
    if (source instanceof HTMLImageElement && (!source.complete || !source.naturalWidth)) {
      return;
    }

    setIsScanningPhoto(true);
    try {
      updateMediaLayout();
      const found = await detect(source, minConfidence);
      setDetections(found);
    } catch (err) {
      console.error('Still image detection failed:', err);
    } finally {
      setIsScanningPhoto(false);
    }
  }, [modelStatus, inputMode, isFrozen, detect, minConfidence, updateMediaLayout]);

  useEffect(() => {
    if (inputMode === 'upload' && uploadedImageUrl && modelStatus === 'ready') {
      const timer = window.setTimeout(() => {
        runStillDetection();
      }, 60);
      return () => window.clearTimeout(timer);
    }
    if (inputMode === 'camera' && isFrozen && modelStatus === 'ready') {
      runStillDetection();
    }
  }, [inputMode, uploadedImageUrl, isFrozen, modelStatus, minConfidence, runStillDetection]);

  const handleToggleFreeze = () => {
    if (isFrozen) {
      setIsFrozen(false);
      setFrozenDataUrl(null);
      frozenCanvasRef.current = null;
      return;
    }

    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const snapshot = snapshotVideoToCanvas(video);
    if (!snapshot) return;

    frozenCanvasRef.current = snapshot;
    setFrozenDataUrl(snapshot.toDataURL('image/jpeg', 0.9));
    setIsFrozen(true);
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setUploadedImageUrl(reader.result);
        setInputMode('upload');
        setDetections([]);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSelectDetection = (obj: DetectedObject) => {
    let source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null = null;
    if (inputMode === 'upload') {
      source = stillImgRef.current;
    } else if (isFrozen && frozenCanvasRef.current) {
      source = frozenCanvasRef.current;
    } else {
      source = videoRef.current;
    }

    const thumb = source ? cropObjectThumbnail(source, obj.bbox, 320) : null;
    setDraft({
      label: obj.label,
      confidence: obj.score,
      imageDataUrl: thumb || null,
      source: inputMode === 'upload' ? 'upload' : 'camera',
    });
  };

  const handleModalSaved = (item: VocabularyItem, mode: 'added' | 'updated') => {
    onWordSaved(item, mode);
    setToast(
      mode === 'added'
        ? `Saved "${item.word}" (${item.spanish || 'English'}) to your table`
        : `Updated "${item.word}" (seen ${item.timesSeen}x)`
    );
    window.setTimeout(() => setToast(null), 3200);
  };

  const activeStillUrl = inputMode === 'upload' ? uploadedImageUrl : frozenDataUrl;

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl bg-slate-900 border border-slate-800 p-1">
          <button
            type="button"
            onClick={() => setInputMode('camera')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition ${
              inputMode === 'camera'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Camera className="w-4 h-4" />
            Live Camera
          </button>
          <button
            type="button"
            onClick={() => setInputMode('upload')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition ${
              inputMode === 'upload'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Upload className="w-4 h-4" />
            Photo Upload
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleUploadFile}
          className="hidden"
        />

        <div className="flex items-center gap-2">
          {/* Model Status Pill */}
          {modelStatus === 'loading' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading AI Model…
            </span>
          )}
          {modelStatus === 'ready' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              On-Device AI Ready
            </span>
          )}
          {modelStatus === 'error' && (
            <button
              type="button"
              onClick={retry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-medium hover:bg-rose-500/25"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Model
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowControls((v) => !v)}
            className={`p-2 rounded-xl border transition ${
              showControls
                ? 'bg-slate-800 border-indigo-500 text-indigo-300'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
            }`}
            title="Detection sensitivity"
            aria-label="Toggle detection settings"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Confidence Slider Drawer */}
      {showControls && (
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 rounded-xl bg-slate-900 border border-slate-800">
          <div className="flex items-center gap-3 flex-1 min-w-[220px]">
            <label
              htmlFor="confidence-slider"
              className="text-xs font-medium text-slate-300 whitespace-nowrap"
            >
              Min Confidence: <strong className="text-indigo-400">{Math.round(minConfidence * 100)}%</strong>
            </label>
            <input
              id="confidence-slider"
              type="range"
              min={0.3}
              max={0.85}
              step={0.05}
              value={minConfidence}
              onChange={(e) => setMinConfidence(parseFloat(e.target.value))}
              className="flex-1 accent-indigo-500"
            />
          </div>
          <p className="text-xs text-slate-400">
            Lower to detect more objects; raise for stricter accuracy.
          </p>
        </div>
      )}

      {/* Model Error Banner */}
      {modelError && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-sm">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{modelError}</span>
          </div>
          <button
            type="button"
            onClick={retry}
            className="px-3 py-1 rounded-lg bg-rose-500 text-white text-xs font-semibold hover:bg-rose-400"
          >
            Retry
          </button>
        </div>
      )}

      {/* Simulated / Green Fake Camera Notice */}
      {inputMode === 'camera' && cameraActive && isSimulatedCamera && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs sm:text-sm">
          <div className="flex items-start gap-2 max-w-2xl">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <span>
              <strong>Simulated camera detected ({activeCameraLabel}).</strong> Built-in preview
              browsers feed a green test stream instead of your physical webcam. Open{' '}
              <code className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-100">
                http://localhost:5173
              </code>{' '}
              in Chrome or Edge to use your real camera, or test immediately with{' '}
              <strong>Photo Upload</strong>.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setInputMode('upload')}
            className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 text-xs font-bold hover:bg-amber-400 transition shrink-0"
          >
            Switch to Photo Upload
          </button>
        </div>
      )}

      {/* Camera Device Selector (when multiple cameras exist) */}
      {inputMode === 'camera' && cameras.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-xs">
          <label htmlFor="camera-device-select" className="text-slate-400 font-medium">
            Camera Device:
          </label>
          <select
            id="camera-device-select"
            value={selectedDeviceId}
            onChange={(e) => {
              selectedDeviceIdRef.current = e.target.value;
              setSelectedDeviceId(e.target.value);
              startCamera(e.target.value);
            }}
            className="flex-1 max-w-sm rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
          >
            {cameras.map((cam, idx) => (
              <option key={cam.deviceId || idx} value={cam.deviceId}>
                {cam.label || `Camera ${idx + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Main Viewfinder */}
      <div
        ref={containerRef}
        className="relative w-full aspect-[4/3] sm:aspect-[16/10] max-h-[58vh] rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 shadow-xl select-none"
      >
        {/* Live Video Stream (kept mounted without display:none during playback to avoid green GPU texture issues) */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={updateMediaLayout}
          className={`w-full h-full object-contain bg-black transition-opacity ${
            inputMode === 'camera' && !isFrozen && cameraActive
              ? 'opacity-100'
              : 'opacity-0 pointer-events-none'
          }`}
        />

        {/* Frozen Frame or Uploaded Photo */}
        {activeStillUrl && (
          <img
            ref={stillImgRef}
            src={activeStillUrl}
            alt="Captured frame for object detection"
            onLoad={() => {
              updateMediaLayout();
              if (inputMode === 'upload') {
                runStillDetection();
              }
            }}
            className="absolute inset-0 w-full h-full object-contain bg-black"
          />
        )}

        {/* Camera Error / Empty Upload Fallback */}
        {inputMode === 'camera' && !cameraActive && !isFrozen && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/90">
            {cameraError ? (
              <>
                <CameraOff className="w-12 h-12 text-slate-500 mb-3" />
                <p className="text-sm text-slate-300 max-w-md mb-4">{cameraError}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => startCamera()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium transition"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Try Camera Again
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
                  >
                    <Upload className="w-4 h-4" />
                    Upload Photo Instead
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 text-slate-400">
                <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
                <span className="text-sm">Starting camera…</span>
              </div>
            )}
          </div>
        )}

        {inputMode === 'upload' && !uploadedImageUrl && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
            <Upload className="w-12 h-12 text-slate-500 mb-3" />
            <p className="text-base font-medium text-slate-200 mb-1">
              Detect objects from any photo
            </p>
            <p className="text-xs text-slate-400 mb-4 max-w-sm">
              Choose a photo from your device to automatically detect objects and save them to your English–Spanish table.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold transition"
            >
              <Upload className="w-4 h-4" />
              Choose Photo
            </button>
          </div>
        )}

        {/* Interactive Bounding Box Overlay */}
        {mediaLayout &&
          detections.length > 0 &&
          ((inputMode === 'camera' && (cameraActive || isFrozen)) ||
            (inputMode === 'upload' && Boolean(uploadedImageUrl))) && (
            <div className="absolute inset-0 pointer-events-none">
              {detections.map((obj, index) => {
                const scaleX = mediaLayout.renderWidth / mediaLayout.naturalWidth;
                const scaleY = mediaLayout.renderHeight / mediaLayout.naturalHeight;
                const left = mediaLayout.offsetX + obj.bbox[0] * scaleX;
                const top = mediaLayout.offsetY + obj.bbox[1] * scaleY;
                const width = obj.bbox[2] * scaleX;
                const height = obj.bbox[3] * scaleY;
                const color = BOX_COLORS[index % BOX_COLORS.length];
                const dict = lookupDictionaryEntry(obj.label);

                return (
                  <button
                    key={obj.id}
                    type="button"
                    onClick={() => handleSelectDetection(obj)}
                    style={{
                      left: `${left}px`,
                      top: `${top}px`,
                      width: `${width}px`,
                      height: `${height}px`,
                      borderColor: color,
                    }}
                    className="absolute pointer-events-auto border-2 rounded-lg transition hover:bg-white/10 focus:outline-none group cursor-pointer"
                    title={`Tap to save "${dict.word}"`}
                  >
                    <span
                      style={{ backgroundColor: color }}
                      className="absolute -top-7 left-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold text-white shadow whitespace-nowrap"
                    >
                      <span>{dict.word}</span>
                      {dict.spanish && (
                        <span className="opacity-85 font-normal hidden sm:inline">
                          · {dict.spanish.split('/')[0].trim()}
                        </span>
                      )}
                      <span className="opacity-80">{Math.round(obj.score * 100)}%</span>
                      <Plus className="w-3.5 h-3.5 ml-0.5" />
                    </span>
                  </button>
                );
              })}
            </div>
          )}

        {/* Scanning Photo Indicator */}
        {isScanningPhoto && (
          <div className="absolute top-3 right-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/80 text-indigo-300 text-xs font-medium backdrop-blur">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Detecting objects…
          </div>
        )}

        {/* Frozen Badge */}
        {isFrozen && inputMode === 'camera' && (
          <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500 text-slate-950 text-xs font-bold shadow">
            <Pause className="w-3.5 h-3.5" />
            FRAME FROZEN — Tap any box to save
          </div>
        )}

        {/* Camera Action Controls */}
        <div className="absolute bottom-3 inset-x-3 flex items-center justify-between gap-2 pointer-events-none">
          {inputMode === 'camera' && cameraActive ? (
            <>
              <button
                type="button"
                onClick={() => {
                  selectedDeviceIdRef.current = '';
                  setSelectedDeviceId('');
                  setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
                }}
                className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 text-white text-xs font-medium border border-slate-700/80 backdrop-blur transition"
              >
                <SwitchCamera className="w-4 h-4" />
                Flip
              </button>

              <button
                type="button"
                onClick={handleToggleFreeze}
                className={`pointer-events-auto inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold shadow-lg backdrop-blur transition ${
                  isFrozen
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-white text-slate-950 hover:bg-slate-200'
                }`}
              >
                {isFrozen ? (
                  <>
                    <Play className="w-4 h-4" />
                    Resume Live
                  </>
                ) : (
                  <>
                    <Pause className="w-4 h-4" />
                    Freeze Frame
                  </>
                )}
              </button>
            </>
          ) : inputMode === 'upload' && uploadedImageUrl ? (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="pointer-events-auto ml-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 text-white text-xs font-medium border border-slate-700 backdrop-blur transition"
            >
              <Upload className="w-4 h-4" />
              Upload Another Photo
            </button>
          ) : null}
        </div>
      </div>

      {/* Detected Objects Quick-Tap Bar */}
      <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4">
        <div className="flex items-center justify-between mb-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Detected Objects ({detections.length}) — Tap to Save
          </h3>
          {detections.length > 0 && (
            <span className="text-xs text-slate-500">Auto-fills English + Spanish</span>
          )}
        </div>

        {detections.length === 0 ? (
          <p className="text-sm text-slate-400">
            {modelStatus !== 'ready'
              ? 'Waiting for the on-device detector to finish loading…'
              : 'Point your camera at everyday objects (cup, laptop, chair, book, bottle, phone…) or upload a photo.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {detections.map((obj, idx) => {
              const dict = lookupDictionaryEntry(obj.label);
              const color = BOX_COLORS[idx % BOX_COLORS.length];
              return (
                <button
                  key={obj.id}
                  type="button"
                  onClick={() => handleSelectDetection(obj)}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-sm transition group"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span className="font-semibold text-white">{dict.word}</span>
                  {dict.spanish && (
                    <span className="text-xs text-indigo-300">
                      ({dict.spanish.split('/')[0].trim()})
                    </span>
                  )}
                  <span className="text-xs text-slate-500">
                    {Math.round(obj.score * 100)}%
                  </span>
                  <Plus className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Saved Toast Notification */}
      {toast && (
        <div className="fixed bottom-20 sm:bottom-6 right-4 sm:right-6 z-40 inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-sm shadow-xl">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {toast}
        </div>
      )}

      {/* Quick Save Drawer / Modal */}
      <QuickSaveModal
        draft={draft}
        onClose={() => setDraft(null)}
        onSaved={handleModalSaved}
      />
    </div>
  );
}
