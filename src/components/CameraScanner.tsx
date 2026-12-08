import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Crosshair,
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
import { useObjectDetector, type DetectorEngine } from '../hooks/useObjectDetector';
import type {
  DetectedObject,
  LabelSuggestion,
  RawMatchHint,
  VocabularyItem,
} from '../types/vocab';
import {
  canvasToThumbnailDataUrl,
  cropCenterToCanvas,
  cropObjectToCanvas,
  snapshotVideoToCanvas,
} from '../utils/imageCrop';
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
  const {
    engine,
    setEngine,
    status: modelStatus,
    error: modelError,
    detect,
    classifyImage,
    retry,
  } = useObjectDetector('yolo-oiv7');

  const [inputMode, setInputMode] = useState<InputMode>('camera');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [activeCameraLabel, setActiveCameraLabel] = useState<string>('');
  const [activeResolution, setActiveResolution] = useState<string>('');
  const [isGreenStream, setIsGreenStream] = useState(false);
  const [useCanvasRender, setUseCanvasRender] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isFrozen, setIsFrozen] = useState(false);
  const [frozenDataUrl, setFrozenDataUrl] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [minConfidence, setMinConfidence] = useState(0.35);
  const [hideBroadLabels, setHideBroadLabels] = useState(true);
  const [showControls, setShowControls] = useState(false);
  const [detections, setDetections] = useState<DetectedObject[]>([]);
  const [rawHint, setRawHint] = useState<RawMatchHint | null>(null);
  const [isScanningPhoto, setIsScanningPhoto] = useState(false);
  const [isIdentifying, setIsIdentifying] = useState(false);
  const [draft, setDraft] = useState<QuickSaveDraft | null>(null);
  const [mediaLayout, setMediaLayout] = useState<MediaLayout | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stillImgRef = useRef<HTMLImageElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const detectingRef = useRef(false);
  const selectedDeviceIdRef = useRef('');
  const prevFrameLabelsRef = useRef<Set<string>>(new Set());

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
        // Use standard 640x480 / default camera constraints first to avoid Windows NV12 green-frame bugs
        const preferredConstraints: MediaTrackConstraints = deviceToUse
          ? { deviceId: { exact: deviceToUse }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: { ideal: facingMode }, width: { ideal: 640 }, height: { ideal: 480 } };

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: preferredConstraints,
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: deviceToUse ? { deviceId: { exact: deviceToUse } } : true,
            audio: false,
          });
        }

        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
        setCameras(videoInputs);

        let activeTrack = stream.getVideoTracks()[0];
        let trackLabel = activeTrack?.label ?? '';
        let trackDeviceId = activeTrack?.getSettings()?.deviceId ?? '';

        // Auto-skip Windows Hello IR or virtual cameras if a standard webcam exists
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
        setIsGreenStream(false);
        if (trackDeviceId) {
          selectedDeviceIdRef.current = trackDeviceId;
          setSelectedDeviceId(trackDeviceId);
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          if (videoRef.current.videoWidth && videoRef.current.videoHeight) {
            setActiveResolution(
              `${videoRef.current.videoWidth}×${videoRef.current.videoHeight}`
            );
          }
        }
        prevFrameLabelsRef.current = new Set();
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

  // Render live video through a 2D canvas to bypass Chromium hardware-overlay green-screen bugs,
  // and sample pixels periodically to detect blank YUV (all-green) camera streams.
  useEffect(() => {
    if (inputMode !== 'camera' || !cameraActive || isFrozen) return;

    let rafId = 0;
    let frameCount = 0;

    const renderLoop = () => {
      const video = videoRef.current;
      const canvas = previewCanvasRef.current;

      if (video && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        if (canvas && useCanvasRender) {
          if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            setActiveResolution(`${video.videoWidth}×${video.videoHeight}`);
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

            // Check every ~45 frames if the raw pixel stream itself is solid green (blank YUV / fake stream)
            if (frameCount === 20 || (frameCount > 20 && frameCount % 90 === 0)) {
              try {
                const sampleW = Math.min(32, canvas.width);
                const sampleH = Math.min(24, canvas.height);
                const stepX = Math.max(1, Math.floor(canvas.width / sampleW));
                const stepY = Math.max(1, Math.floor(canvas.height / sampleH));
                const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                let greenPixels = 0;
                let totalChecked = 0;
                for (let y = 0; y < canvas.height; y += stepY) {
                  for (let x = 0; x < canvas.width; x += stepX) {
                    const idx = (y * canvas.width + x) * 4;
                    const r = data[idx];
                    const g = data[idx + 1];
                    const b = data[idx + 2];
                    totalChecked++;
                    if (g > 85 && g > r * 1.6 && g > b * 1.6) {
                      greenPixels++;
                    }
                  }
                }
                const ratio = totalChecked > 0 ? greenPixels / totalChecked : 0;
                setIsGreenStream(ratio > 0.72);
              } catch {
                // Ignore readback errors
              }
            }
          }
        }
        frameCount++;
      }

      rafId = window.requestAnimationFrame(renderLoop);
    };

    rafId = window.requestAnimationFrame(renderLoop);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [inputMode, cameraActive, isFrozen, useCanvasRender]);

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

  // Real-time throttled detection loop with 2-frame consensus smoothing to reduce false positives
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
        const { objects: found, topRawHint } = await detect(
          video,
          minConfidence,
          hideBroadLabels
        );
        if (!cancelled) {
          const prevLabels = prevFrameLabelsRef.current;
          const nextLabels = new Set(found.map((d) => d.label));

          // Keep detections that are high-confidence OR confirmed across 2 consecutive frames
          const highThreshold = engine === 'yolo-oiv7' ? 0.52 : 0.7;
          const stabilized = found.filter(
            (d) => d.score >= highThreshold || prevLabels.has(d.label)
          );
          prevFrameLabelsRef.current = nextLabels;
          setDetections(stabilized);

          if (stabilized.length > 0) {
            setRawHint(null);
          } else if (found.length > 0) {
            setRawHint({
              label: found[0].label,
              score: found[0].score,
              reason: 'stabilizing',
              bbox: found[0].bbox,
            });
          } else {
            setRawHint(topRawHint);
          }
        }
      } catch (err) {
        console.error('Detection frame error:', err);
      } finally {
        detectingRef.current = false;
      }
    }, engine === 'yolo-oiv7' ? 360 : 240);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    inputMode,
    cameraActive,
    isFrozen,
    modelStatus,
    minConfidence,
    hideBroadLabels,
    engine,
    detect,
    draft,
    updateMediaLayout,
  ]);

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
      const { objects: found, topRawHint } = await detect(
        source,
        minConfidence,
        hideBroadLabels
      );
      setDetections(found);
      setRawHint(found.length === 0 ? topRawHint : null);
    } catch (err) {
      console.error('Still image detection failed:', err);
    } finally {
      setIsScanningPhoto(false);
    }
  }, [modelStatus, inputMode, isFrozen, detect, minConfidence, hideBroadLabels, updateMediaLayout]);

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
  }, [
    inputMode,
    uploadedImageUrl,
    isFrozen,
    modelStatus,
    minConfidence,
    hideBroadLabels,
    engine,
    runStillDetection,
  ]);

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
    setFrozenDataUrl(snapshot.toDataURL('image/jpeg', 0.92));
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

  const getActiveMediaSource = ():
    | HTMLVideoElement
    | HTMLImageElement
    | HTMLCanvasElement
    | null => {
    if (inputMode === 'upload') return stillImgRef.current;
    if (isFrozen && frozenCanvasRef.current) return frozenCanvasRef.current;
    return videoRef.current;
  };

  /**
   * When tapping a detected bounding box, crops the object AND runs the 1,000-class
   * classifier on the crop so the user gets refined Top-4 label suggestions in Quick-Save.
   */
  const handleSelectDetection = async (obj: DetectedObject) => {
    const source = getActiveMediaSource();
    const croppedCanvas = source ? cropObjectToCanvas(source, obj.bbox, 384) : null;
    const thumb = croppedCanvas ? canvasToThumbnailDataUrl(croppedCanvas) : null;

    const primaryEntry = lookupDictionaryEntry(obj.label);
    const merged: LabelSuggestion[] = [
      { label: primaryEntry.word, score: obj.score, source: 'detector' },
    ];

    if (croppedCanvas && modelStatus === 'ready') {
      setIsIdentifying(true);
      try {
        const refined = await classifyImage(croppedCanvas, 4);
        const existingKeys = new Set([primaryEntry.word.toLowerCase()]);
        for (const sug of refined) {
          const sugWord = lookupDictionaryEntry(sug.label).word;
          const key = sugWord.toLowerCase();
          if (!existingKeys.has(key) && sug.score >= 0.15) {
            existingKeys.add(key);
            merged.push({ ...sug, label: sugWord });
          }
        }
      } catch (err) {
        console.warn('1,000-class crop refinement skipped:', err);
      } finally {
        setIsIdentifying(false);
      }
    }

    // If the 1,000-class classifier is very confident (>= 0.60) and detector confidence was low (< 0.65),
    // promote the classifier's specific match (e.g., "coffee mug" instead of a weak "vase").
    const topRefined = merged.find((m) => m.source === 'classifier');
    const chosen =
      topRefined && topRefined.score >= 0.6 && obj.score < 0.65 ? topRefined : merged[0];

    setDraft({
      label: chosen.label,
      confidence: chosen.score,
      imageDataUrl: thumb,
      source: inputMode === 'upload' ? 'upload' : 'camera',
      suggestions: merged.slice(0, 4),
    });
  };

  /**
   * 1,000-class "Identify Center / Photo" action for objects outside the 80 COCO classes
   * (e.g., sunglasses, headphones, wristwatch, pen, lamp, shoe, wallet, camera, guitar).
   */
  const handleIdentifyCenter = async () => {
    const source = getActiveMediaSource();
    if (!source || modelStatus !== 'ready' || isIdentifying) return;

    const centerCrop = cropCenterToCanvas(source, inputMode === 'upload' ? 0.85 : 0.68, 384);
    if (!centerCrop) return;

    setIsIdentifying(true);
    try {
      const suggestions = await classifyImage(centerCrop.canvas, 4);
      const top = suggestions[0];
      setDraft({
        label: top?.label ?? '',
        confidence: top?.score ?? null,
        imageDataUrl: centerCrop.dataUrl,
        source: inputMode === 'upload' ? 'upload' : 'camera',
        suggestions,
      });
    } catch (err) {
      console.error('Center identification failed:', err);
      setToast('Could not classify this image. Try moving closer or adjusting lighting.');
      window.setTimeout(() => setToast(null), 3200);
    } finally {
      setIsIdentifying(false);
    }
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
  const canIdentifyCenter =
    modelStatus === 'ready' &&
    ((inputMode === 'camera' && (cameraActive || isFrozen)) ||
      (inputMode === 'upload' && Boolean(uploadedImageUrl)));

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

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label="Object detection model"
            value={engine}
            onChange={(e) => {
              const next = e.target.value as DetectorEngine;
              setEngine(next);
              setDetections([]);
              setRawHint(null);
              prevFrameLabelsRef.current = new Set();
              setMinConfidence(next === 'yolo-oiv7' ? 0.35 : 0.5);
            }}
            className="px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-700 text-xs font-medium text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            <option value="yolo-oiv7">YOLOv8 Open Images (601)</option>
            <option value="mediapipe">MediaPipe Fast (80)</option>
          </select>

          {modelStatus === 'loading' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {engine === 'yolo-oiv7' ? 'Loading YOLOv8 (601)…' : 'Loading MediaPipe…'}
            </span>
          )}
          {modelStatus === 'ready' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              {engine === 'yolo-oiv7' ? 'YOLOv8-OIV7 Ready' : 'MediaPipe Ready'}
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
              Min Confidence:{' '}
              <strong className="text-indigo-400">{Math.round(minConfidence * 100)}%</strong>
            </label>
            <input
              id="confidence-slider"
              type="range"
              min={0.2}
              max={0.85}
              step={0.05}
              value={minConfidence}
              onChange={(e) => setMinConfidence(parseFloat(e.target.value))}
              className="flex-1 accent-indigo-500"
            />
          </div>

          {engine === 'yolo-oiv7' && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideBroadLabels}
                onChange={(e) => setHideBroadLabels(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950 accent-indigo-500"
              />
              Hide broad &amp; body-part labels
            </label>
          )}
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

      {/* Simulated or Blank-Green Camera Diagnostic Banner */}
      {inputMode === 'camera' && cameraActive && (isSimulatedCamera || isGreenStream) && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs sm:text-sm">
          <div className="flex items-start gap-2 max-w-2xl">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <span>
              <strong>
                Green camera stream detected
                {activeCameraLabel ? ` (${activeCameraLabel})` : ''}.
              </strong>{' '}
              {isSimulatedCamera
                ? 'This embedded browser uses a simulated green test camera instead of your physical webcam.'
                : 'Your browser or camera driver is sending an empty green video frame (common inside embedded preview tabs, or when an IR/virtual camera or another app like Zoom/Teams is holding the webcam).'}{' '}
              Try opening{' '}
              <code className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-100">
                http://localhost:5173
              </code>{' '}
              in <strong>Chrome or Edge</strong>, pick another camera below, or use{' '}
              <strong>Photo Upload</strong>.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {cameras.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const idx = cameras.findIndex((c) => c.deviceId === selectedDeviceId);
                  const nextCam = cameras[(idx + 1) % cameras.length];
                  if (nextCam) {
                    selectedDeviceIdRef.current = nextCam.deviceId;
                    setSelectedDeviceId(nextCam.deviceId);
                    startCamera(nextCam.deviceId);
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold hover:bg-slate-700 transition"
              >
                Try Next Camera
              </button>
            )}
            <button
              type="button"
              onClick={() => setInputMode('upload')}
              className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 text-xs font-bold hover:bg-amber-400 transition"
            >
              Switch to Photo Upload
            </button>
          </div>
        </div>
      )}

      {/* Active Camera Info & Device Selector */}
      {inputMode === 'camera' && (cameras.length > 1 || activeCameraLabel) && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-slate-400 font-medium shrink-0">Camera:</span>
            {cameras.length > 1 ? (
              <select
                id="camera-device-select"
                value={selectedDeviceId}
                onChange={(e) => {
                  selectedDeviceIdRef.current = e.target.value;
                  setSelectedDeviceId(e.target.value);
                  startCamera(e.target.value);
                }}
                className="max-w-xs rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1 text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                {cameras.map((cam, idx) => (
                  <option key={cam.deviceId || idx} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-slate-200 truncate">
                {activeCameraLabel || 'Default Camera'}
              </span>
            )}
            {activeResolution && (
              <span className="text-slate-500 shrink-0">({activeResolution})</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setUseCanvasRender((v) => !v)}
            className="text-[11px] px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-slate-300 hover:text-white transition"
            title="Toggle between 2D Canvas and direct Video rendering"
          >
            Renderer: {useCanvasRender ? 'Canvas (Safe)' : 'Direct Video'}
          </button>
        </div>
      )}

      {/* Main Viewfinder */}
      <div
        ref={containerRef}
        className="relative w-full aspect-[4/3] sm:aspect-[16/10] max-h-[58vh] rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 shadow-xl select-none"
      >
        {/* Underlying Video Stream */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={() => {
            updateMediaLayout();
            if (videoRef.current?.videoWidth && videoRef.current?.videoHeight) {
              setActiveResolution(
                `${videoRef.current.videoWidth}×${videoRef.current.videoHeight}`
              );
            }
          }}
          className={`w-full h-full object-contain bg-black transition-opacity ${
            inputMode === 'camera' && !isFrozen && cameraActive && !useCanvasRender
              ? 'opacity-100'
              : 'opacity-0 pointer-events-none'
          }`}
        />

        {/* Safe 2D Canvas Live Mirror (avoids Chromium hardware video overlay green screens) */}
        <canvas
          ref={previewCanvasRef}
          className={`absolute inset-0 w-full h-full object-contain bg-black pointer-events-none transition-opacity ${
            inputMode === 'camera' && !isFrozen && cameraActive && useCanvasRender
              ? 'opacity-100'
              : 'opacity-0'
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

        {/* Subtle Center Aim Reticle when no boxes are active */}
        {canIdentifyCenter && detections.length === 0 && !isScanningPhoto && (
          <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
            <div className="w-40 h-40 sm:w-48 sm:h-48 rounded-2xl border-2 border-dashed border-white/25" />
          </div>
        )}

        {/* Camera Error / Loading Fallback */}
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
              Choose a photo from your device to detect 600+ everyday objects with YOLOv8 Open Images V7.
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
                    title={`Tap to refine & save "${dict.word}"`}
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

        {/* Scanning / Refining Indicator */}
        {(isScanningPhoto || isIdentifying) && (
          <div className="absolute top-3 right-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/85 text-indigo-300 text-xs font-medium backdrop-blur">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {isIdentifying ? 'Refining with 1K AI…' : 'Detecting objects…'}
          </div>
        )}

        {/* Frozen Badge */}
        {isFrozen && inputMode === 'camera' && (
          <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500 text-slate-950 text-xs font-bold shadow">
            <Pause className="w-3.5 h-3.5" />
            FRAME FROZEN — Tap any box or Identify Center
          </div>
        )}

        {/* Camera / Photo Action Controls */}
        <div className="absolute bottom-3 inset-x-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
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

              <div className="flex items-center gap-2 pointer-events-auto">
                <button
                  type="button"
                  disabled={!canIdentifyCenter || isIdentifying}
                  onClick={handleIdentifyCenter}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg backdrop-blur transition disabled:opacity-50"
                  title="Identify the centered object using 1,000-class AI"
                >
                  <Crosshair className="w-4 h-4" />
                  Identify Center (1K)
                </button>

                <button
                  type="button"
                  onClick={handleToggleFreeze}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold shadow-lg backdrop-blur transition ${
                    isFrozen
                      ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                      : 'bg-white text-slate-950 hover:bg-slate-200'
                  }`}
                >
                  {isFrozen ? (
                    <>
                      <Play className="w-4 h-4" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4" />
                      Freeze
                    </>
                  )}
                </button>
              </div>
            </>
          ) : inputMode === 'upload' && uploadedImageUrl ? (
            <div className="ml-auto flex items-center gap-2 pointer-events-auto">
              <button
                type="button"
                disabled={!canIdentifyCenter || isIdentifying}
                onClick={handleIdentifyCenter}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg transition disabled:opacity-50"
              >
                <Crosshair className="w-4 h-4" />
                Identify Whole Photo (1K)
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 text-white text-xs font-medium border border-slate-700 backdrop-blur transition"
              >
                <Upload className="w-4 h-4" />
                Another Photo
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Detected Objects Quick-Tap Bar */}
      <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4">
        <div className="flex items-center justify-between mb-2.5 flex-wrap gap-1">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Detected Objects ({detections.length}) — Tap to Refine & Save
          </h3>
          <span className="text-xs text-slate-500">
            Object not listed? Center it & tap <strong>Identify Center (1K)</strong>
          </span>
        </div>

        {detections.length === 0 ? (
          <div className="space-y-2.5">
            {modelStatus === 'ready' && rawHint ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-slate-400">Closest raw match:</span>
                  <span className="font-semibold text-white">
                    {lookupDictionaryEntry(rawHint.label).word}
                  </span>
                  {lookupDictionaryEntry(rawHint.label).spanish && (
                    <span className="text-indigo-300">
                      ({lookupDictionaryEntry(rawHint.label).spanish.split('/')[0].trim()})
                    </span>
                  )}
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-medium">
                    {Math.round(rawHint.score * 100)}%
                  </span>
                  <span className="text-slate-500">
                    {rawHint.reason === 'below-threshold'
                      ? `— below ${Math.round(minConfidence * 100)}% threshold`
                      : rawHint.reason === 'filtered-broad'
                        ? '— hidden by broad-label filter'
                        : '— confirming… hold steady'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {rawHint.reason === 'filtered-broad' && (
                    <button
                      type="button"
                      onClick={() => setHideBroadLabels(false)}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium transition"
                    >
                      Show broad labels
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectDetection({
                        id: `raw-${rawHint.label}`,
                        label: rawHint.label,
                        score: rawHint.score,
                        bbox: rawHint.bbox,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/90 hover:bg-indigo-500 text-white font-semibold transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Use anyway
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">
                {modelStatus !== 'ready'
                  ? 'Loading YOLOv8 Open Images (601 classes)…'
                  : 'No objects seen yet. Move back slightly in good lighting, or center an item in the dashed box and tap "Identify Center (1K)".'}
              </p>
            )}
          </div>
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
