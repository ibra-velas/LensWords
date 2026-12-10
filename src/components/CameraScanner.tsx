import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Crosshair,
  Eye,
  EyeOff,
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
  X,
  Sparkles,
} from 'lucide-react';
import { useObjectDetector, type DetectorEngine } from '../hooks/useObjectDetector';
import type {
  DetectedObject,
  LabelSuggestion,
  RawMatchHint,
  SceneContext,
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
import {
  mergeFrozenStillDetections,
  MultiFrameDetectionTracker,
} from '../utils/detectionTracker';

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

// Guacamaya Roja 5-color harmonious detection palette
const BOX_COLORS = [
  '#2563EB', // Azul Cobalto
  '#16A34A', // Verde Selva
  '#F59E0B', // Amarillo Oro
  '#EF4444', // Rojo Coral
  '#06B6D4', // Turquesa Pluma
];

const SCENE_OPTIONS: { value: SceneContext; label: string; emoji: string }[] = [
  { value: 'all', label: 'Todos (321)', emoji: '🌎' },
  { value: 'desk', label: 'Escritorio y tech', emoji: '💻' },
  { value: 'barber', label: 'Barbería y belleza', emoji: '💈' },
  { value: 'kitchen', label: 'Cocina y comida', emoji: '🍳' },
  { value: 'home', label: 'Hogar y herramientas', emoji: '🛋️' },
  { value: 'personal', label: 'Personal', emoji: '🎒' },
  { value: 'outdoors', label: 'Exterior', emoji: '🌿' },
];

export function CameraScanner({ onWordSaved }: CameraScannerProps) {
  const {
    engine,
    setEngine,
    status: modelStatus,
    backend: modelBackend,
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
  const [isGreenStream, setIsGreenStream] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isFrozen, setIsFrozen] = useState(false);
  const [frozenDataUrl, setFrozenDataUrl] = useState<string | null>(null);
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null);
  const [boxesOnlyMode, setBoxesOnlyMode] = useState(true);
  const [sceneContext, setSceneContext] = useState<SceneContext>('all');
  const [showControls, setShowControls] = useState(false);
  const minConfidence = engine === 'yolo-oiv7' ? 0.2 : 0.45;
  const hideBroadLabels = true;
  const useCanvasRender = true;
  const [detections, setDetections] = useState<DetectedObject[]>([]);
  const [rawHint, setRawHint] = useState<RawMatchHint | null>(null);
  const [isScanningPhoto, setIsScanningPhoto] = useState(false);
  const [isIdentifying, setIsIdentifying] = useState(false);
  const [draft, setDraft] = useState<QuickSaveDraft | null>(null);
  const [mediaLayout, setMediaLayout] = useState<MediaLayout | null>(null);
  const [dragBox, setDragBox] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stillImgRef = useRef<HTMLImageElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const detectingRef = useRef(false);
  const stillScanIdRef = useRef(0);
  const selectedDeviceIdRef = useRef('');
  const trackerRef = useRef<MultiFrameDetectionTracker>(new MultiFrameDetectionTracker());
  const frozenLiveTracksRef = useRef<DetectedObject[]>([]);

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
        }
        trackerRef.current.reset();
        frozenLiveTracksRef.current = [];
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

  // Real-time recursive detection loop (yields between frames so the UI never stalls)
  // paired with multi-frame IoU tracking & OIV7 low-confidence persistence promotion.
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
    let timerId = 0;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(runTick, delayMs);
    };

    const runTick = async () => {
      if (cancelled) return;
      if (detectingRef.current) {
        scheduleNext(80);
        return;
      }

      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) {
        scheduleNext(120);
        return;
      }

      detectingRef.current = true;
      let nextDelay = engine === 'yolo-oiv7' ? 140 : 120;

      try {
        updateMediaLayout();
        const result = await detect(video, minConfidence, hideBroadLabels);

        if (!cancelled) {
          const candidates = result.trackCandidates ?? result.objects;
          const isOiv7 = engine === 'yolo-oiv7';
          const persistentFloor = isOiv7
            ? Math.max(0.08, Math.min(minConfidence, minConfidence * 0.45))
            : Math.max(0.22, minConfidence * 0.7);

          const { confirmed, stabilizingHint } = trackerRef.current.update(candidates, {
            minConfidence,
            highConfidence: isOiv7 ? 0.45 : 0.65,
            persistentFloor,
            persistentHitsRequired: isOiv7 ? 3 : 2,
            classAgnostic: boxesOnlyMode,
          });

          setDetections(confirmed);
          if (confirmed.length > 0) {
            setRawHint(null);
          } else {
            setRawHint(stabilizingHint ?? result.topRawHint);
          }

          if (result.provider === 'webgpu') {
            nextDelay = 70;
          } else if (result.provider === 'wasm') {
            nextDelay = 160;
          } else {
            nextDelay = 120;
          }
        }
      } catch (err) {
        console.error('Detection frame error:', err);
        nextDelay = 300;
      } finally {
        detectingRef.current = false;
        scheduleNext(nextDelay);
      }
    };

    scheduleNext(40);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [
    inputMode,
    cameraActive,
    isFrozen,
    modelStatus,
    minConfidence,
    hideBroadLabels,
    boxesOnlyMode,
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

    const scanId = ++stillScanIdRef.current;
    setIsScanningPhoto(true);
    try {
      updateMediaLayout();
      const result = await detect(source, minConfidence, hideBroadLabels);
      if (stillScanIdRef.current !== scanId) return;

      const stillFound =
        inputMode === 'camera' && isFrozen
          ? mergeFrozenStillDetections(
              result.objects,
              result.trackCandidates ?? result.objects,
              frozenLiveTracksRef.current,
              boxesOnlyMode
            )
          : result.objects;

      setDetections(stillFound);
      setRawHint(stillFound.length === 0 ? result.topRawHint : null);
    } catch (err) {
      console.error('Still image detection failed:', err);
    } finally {
      if (stillScanIdRef.current === scanId) {
        setIsScanningPhoto(false);
      }
    }
  }, [modelStatus, inputMode, isFrozen, detect, minConfidence, hideBroadLabels, boxesOnlyMode, updateMediaLayout]);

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
      stillScanIdRef.current += 1;
      setIsScanningPhoto(false);
      frozenLiveTracksRef.current = [];
      trackerRef.current.reset();
      setIsFrozen(false);
      setFrozenDataUrl(null);
      frozenCanvasRef.current = null;
      return;
    }

    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const snapshot = snapshotVideoToCanvas(video);
    if (!snapshot) return;

    frozenLiveTracksRef.current = trackerRef.current.getConfirmedSnapshot();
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
   * When tapping a detected bounding box, crops the object AND cross-checks it
   * with MobileCLIP zero-shot classification:
   * - If MobileCLIP agrees with the box detector -> marks verified & keeps best score.
   * - If MobileCLIP strongly disagrees -> promotes MobileCLIP's label and keeps the
   *   original detector label right beside it in Closest Matches.
   */
  const handleSelectDetection = async (obj: DetectedObject) => {
    const source = getActiveMediaSource();
    const croppedCanvas = source ? cropObjectToCanvas(source, obj.bbox, 384) : null;
    const thumb = croppedCanvas ? canvasToThumbnailDataUrl(croppedCanvas) : null;

    const primaryEntry = lookupDictionaryEntry(obj.label);
    const detectorKey = primaryEntry.word.toLowerCase();
    const detectorSuggestion: LabelSuggestion = {
      label: primaryEntry.word,
      score: obj.score,
      source: 'detector',
    };

    let clipSuggestions: LabelSuggestion[] = [];
    if (croppedCanvas && modelStatus === 'ready') {
      setIsIdentifying(true);
      try {
        const rawRefined = await classifyImage(croppedCanvas, 4, sceneContext);
        const seenClip = new Set<string>();
        for (const sug of rawRefined) {
          const sugWord = lookupDictionaryEntry(sug.label).word;
          const key = sugWord.toLowerCase();
          if (!seenClip.has(key) && sug.score >= 0.04) {
            seenClip.add(key);
            clipSuggestions.push({ ...sug, label: sugWord });
          }
        }
      } catch (err) {
        console.warn('MobileCLIP crop cross-check skipped:', err);
      } finally {
        setIsIdentifying(false);
      }
    }

    if (boxesOnlyMode) {
      // Boxes-Only mode: identify purely with MobileCLIP-S0 on the tapped crop
      // (fall back to detector label only if MobileCLIP produced no match)
      const topClipOnly = clipSuggestions[0];
      if (topClipOnly) {
        setDraft({
          label: topClipOnly.label,
          confidence: topClipOnly.score,
          imageDataUrl: thumb,
          source: inputMode === 'upload' ? 'upload' : 'camera',
          suggestions: clipSuggestions.slice(0, 4),
        });
      } else {
        setDraft({
          label: primaryEntry.word,
          confidence: obj.score,
          imageDataUrl: thumb,
          source: inputMode === 'upload' ? 'upload' : 'camera',
          suggestions: [detectorSuggestion],
        });
      }
      return;
    }

    const topClip = clipSuggestions[0];
    const clipMatchForDetector = clipSuggestions.find(
      (s) => s.label.toLowerCase() === detectorKey
    );

    let chosen: LabelSuggestion = detectorSuggestion;
    let crossCheck: QuickSaveDraft['crossCheck'];

    if (topClip) {
      const agrees =
        topClip.label.toLowerCase() === detectorKey ||
        (clipMatchForDetector !== undefined &&
          topClip.score - clipMatchForDetector.score < 0.12);

      const shouldPromoteClip =
        !agrees &&
        ((topClip.score >= 0.3 && topClip.score > obj.score) ||
          (topClip.score >= 0.4 && !clipMatchForDetector) ||
          (obj.score < 0.5 && topClip.score >= 0.22));

      if (agrees) {
        chosen = {
          label: primaryEntry.word,
          score: Math.max(obj.score, clipMatchForDetector?.score ?? topClip.score),
          source: 'detector',
        };
        crossCheck = {
          status: 'verified',
          detectorLabel: primaryEntry.word,
          detectorScore: obj.score,
        };
      } else if (shouldPromoteClip) {
        chosen = topClip;
        crossCheck = {
          status: 'corrected',
          detectorLabel: primaryEntry.word,
          detectorScore: obj.score,
        };
      } else {
        crossCheck = {
          status: 'alternative',
          detectorLabel: primaryEntry.word,
          detectorScore: obj.score,
        };
      }
    }

    // Build deduplicated Closest Matches starting with chosen primary, then detector + CLIP alternatives
    const ordered: LabelSuggestion[] = [];
    const seenKeys = new Set<string>();
    const pushUnique = (sug: LabelSuggestion) => {
      const key = sug.label.toLowerCase();
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      ordered.push(sug);
    };

    pushUnique(chosen);
    pushUnique(detectorSuggestion);
    for (const sug of clipSuggestions) {
      pushUnique(sug);
    }

    setDraft({
      label: chosen.label,
      confidence: chosen.score,
      imageDataUrl: thumb,
      source: inputMode === 'upload' ? 'upload' : 'camera',
      suggestions: ordered.slice(0, 5),
      crossCheck,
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
      const suggestions = await classifyImage(centerCrop.canvas, 4, sceneContext);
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

  /**
   * Drag-to-Box custom region identification on frozen camera frames or uploaded photos.
   * Crops the user-drawn rectangle and sends it straight to MobileCLIP-S0.
   */
  const handleIdentifyCustomBox = async (bbox: [number, number, number, number]) => {
    const source = getActiveMediaSource();
    if (!source || modelStatus !== 'ready' || isIdentifying) return;

    const croppedCanvas = cropObjectToCanvas(source, bbox, 384);
    if (!croppedCanvas) return;
    const thumb = canvasToThumbnailDataUrl(croppedCanvas);

    setIsIdentifying(true);
    try {
      const suggestions = await classifyImage(croppedCanvas, 4, sceneContext);
      const top = suggestions[0];
      setDraft({
        label: top?.label ?? '',
        confidence: top?.score ?? null,
        imageDataUrl: thumb,
        source: inputMode === 'upload' ? 'upload' : 'camera',
        suggestions,
      });
    } catch (err) {
      console.error('Custom box identification failed:', err);
      setToast('Could not classify that region. Try drawing a slightly larger box.');
      window.setTimeout(() => setToast(null), 3200);
    } finally {
      setIsIdentifying(false);
    }
  };

  const canDragSelect =
    modelStatus === 'ready' &&
    !isIdentifying &&
    Boolean(mediaLayout) &&
    ((inputMode === 'camera' && isFrozen) ||
      (inputMode === 'upload' && Boolean(uploadedImageUrl)));

  const handleDragPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canDragSelect || !mediaLayout || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragBox({ startX: x, startY: y, currentX: x, currentY: y });
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    setDragBox((prev) => (prev ? { ...prev, currentX: x, currentY: y } : null));
  };

  const handleDragPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBox || !mediaLayout) {
      setDragBox(null);
      return;
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const left = Math.min(dragBox.startX, dragBox.currentX);
    const top = Math.min(dragBox.startY, dragBox.currentY);
    const width = Math.abs(dragBox.currentX - dragBox.startX);
    const height = Math.abs(dragBox.currentY - dragBox.startY);
    setDragBox(null);

    // Require a deliberate drag (>= 18x18 px) so accidental taps don't trigger tiny crops
    if (width < 18 || height < 18) return;

    const invScaleX = mediaLayout.naturalWidth / mediaLayout.renderWidth;
    const invScaleY = mediaLayout.naturalHeight / mediaLayout.renderHeight;
    const bbox: [number, number, number, number] = [
      left * invScaleX,
      top * invScaleY,
      width * invScaleX,
      height * invScaleY,
    ];
    void handleIdentifyCustomBox(bbox);
  };

  const handleModalSaved = (item: VocabularyItem, mode: 'added' | 'updated') => {
    onWordSaved(item, mode);
    setToast(
      mode === 'added'
        ? `¡Guardaste "${item.word}"${item.spanish ? ` (${item.spanish})` : ''}! 🔥`
        : `Actualizaste "${item.word}" (vista ${item.timesSeen}×)`
    );
    window.setTimeout(() => setToast(null), 3400);
  };

  const activeStillUrl = inputMode === 'upload' ? uploadedImageUrl : frozenDataUrl;
  const canIdentifyCenter =
    modelStatus === 'ready' &&
    ((inputMode === 'camera' && (cameraActive || isFrozen)) ||
      (inputMode === 'upload' && Boolean(uploadedImageUrl)));

  const activeSceneMeta =
    SCENE_OPTIONS.find((s) => s.value === sceneContext) ?? SCENE_OPTIONS[0];

  return (
    <div className="flex flex-col h-full gap-3.5 sm:gap-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleUploadFile}
        className="hidden"
      />

      {/* Model Error Banner */}
      {modelError && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-red-50 dark:bg-red-500/15 border-2 border-red-200 dark:border-red-500/40 text-red-900 dark:text-red-200 text-sm">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 text-red-500" />
            <span className="font-medium">{modelError}</span>
          </div>
          <button
            type="button"
            onClick={retry}
            className="min-h-12 px-4 rounded-2xl btn-3d btn-3d-coral font-display font-extrabold text-sm"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Simulated or Blank-Green Camera Diagnostic Banner */}
      {inputMode === 'camera' && cameraActive && (isSimulatedCamera || isGreenStream) && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 rounded-2xl bg-amber-50 dark:bg-amber-500/15 border-2 border-amber-300 dark:border-amber-500/40 text-amber-950 dark:text-amber-100 text-xs sm:text-sm">
          <div className="flex items-start gap-2.5 max-w-2xl">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
            <span>
              <strong>
                Se detectó una señal de cámara verde
                {activeCameraLabel ? ` (${activeCameraLabel})` : ''}.
              </strong>{' '}
              {isSimulatedCamera
                ? 'Este navegador embebido usa una cámara simulada en lugar de tu cámara física.'
                : 'Tu navegador o controlador está enviando un cuadro verde vacío (común en cámaras virtuales/IR o cuando otra app usa la cámara).'}{' '}
              Prueba abrir{' '}
              <code className="px-1.5 py-0.5 rounded bg-amber-200/70 dark:bg-slate-900 font-semibold">
                http://localhost:5173
              </code>{' '}
              en <strong>Chrome o Edge</strong>, cambia de cámara o usa{' '}
              <strong>Subir foto</strong>.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                className="min-h-12 px-4 rounded-2xl btn-3d btn-3d-surface text-xs font-extrabold"
              >
                Otra cámara
              </button>
            )}
            <button
              type="button"
              onClick={() => setInputMode('upload')}
              className="min-h-12 px-4 rounded-2xl btn-3d btn-3d-gold text-xs font-extrabold"
            >
              Cambiar a Foto
            </button>
          </div>
        </div>
      )}

      {/* Main Immersive Native-Style Viewfinder */}
      <div
        ref={containerRef}
        className="relative w-full aspect-[3/4] sm:aspect-[16/10] max-h-[65vh] min-h-[380px] rounded-3xl overflow-hidden bg-slate-950 border-2 border-slate-200 dark:border-[#22314D] shadow-xl select-none"
      >
        {/* Underlying Video Stream */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={() => {
            updateMediaLayout();
          }}
          className={`w-full h-full object-contain bg-black transition-opacity ${
            inputMode === 'camera' && !isFrozen && cameraActive && !useCanvasRender
              ? 'opacity-100'
              : 'opacity-0 pointer-events-none'
          }`}
        />

        {/* Safe 2D Canvas Live Mirror */}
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
            alt="Cuadro capturado para detección de objetos"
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
            <div className="w-44 h-44 sm:w-52 sm:h-52 rounded-3xl border-2 border-dashed border-cyan-300/60 shadow-[0_0_24px_rgba(6,182,212,0.15)]" />
          </div>
        )}

        {/* Top Floating Minimal Controls (Mode Pill + AI Status + Settings) */}
        <div className="absolute top-3 inset-x-3 z-30 flex items-center justify-between gap-2 pointer-events-none">
          {/* Camera / Photo Segmented Switch (>= 44px height) */}
          <div className="pointer-events-auto inline-flex items-center rounded-2xl bg-slate-950/75 border border-white/15 p-1 backdrop-blur-md shadow-lg">
            <button
              type="button"
              onClick={() => setInputMode('camera')}
              className={`min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs sm:text-sm font-extrabold font-display transition ${
                inputMode === 'camera'
                  ? 'bg-red-500 text-white shadow'
                  : 'text-slate-200 hover:text-white'
              }`}
            >
              <Camera className="w-4 h-4" />
              Cámara
            </button>
            <button
              type="button"
              onClick={() => setInputMode('upload')}
              className={`min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-xl text-xs sm:text-sm font-extrabold font-display transition ${
                inputMode === 'upload'
                  ? 'bg-blue-600 text-white shadow'
                  : 'text-slate-200 hover:text-white'
              }`}
            >
              <Upload className="w-4 h-4" />
              Foto
            </button>
          </div>

          {/* Right Status + Settings Gear (>= 48x48px) */}
          <div className="pointer-events-auto flex items-center gap-2">
            {modelStatus === 'loading' && (
              <span className="min-h-11 inline-flex items-center gap-1.5 px-3 rounded-2xl bg-slate-950/80 border border-cyan-400/40 text-cyan-200 text-xs font-bold backdrop-blur-md">
                <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                <span className="hidden sm:inline">
                  {engine === 'yolo-oiv7' ? 'Cargando YOLOv8s…' : 'Cargando MediaPipe…'}
                </span>
                <span className="sm:hidden">IA…</span>
              </span>
            )}
            {modelStatus === 'ready' && (
              <button
                type="button"
                onClick={() => setShowControls(true)}
                className="hidden sm:inline-flex min-h-11 items-center gap-2 px-3.5 rounded-2xl bg-slate-950/75 border border-white/15 text-white text-xs font-bold backdrop-blur-md hover:bg-slate-900/90 transition"
                title="Cambiar escena o motor de IA"
              >
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>{activeSceneMeta.emoji}</span>
                <span>{activeSceneMeta.label.split(' ')[0]}</span>
              </button>
            )}
            {modelStatus === 'error' && (
              <button
                type="button"
                onClick={retry}
                className="min-h-11 inline-flex items-center gap-1.5 px-3.5 rounded-2xl bg-red-500 text-white text-xs font-extrabold shadow-lg"
              >
                <RefreshCw className="w-4 h-4" />
                Reintentar
              </button>
            )}

            <button
              type="button"
              aria-expanded={showControls}
              onClick={() => setShowControls(true)}
              className="w-12 h-12 rounded-2xl bg-slate-950/75 hover:bg-slate-900/90 border border-white/20 text-white backdrop-blur-md shadow-lg inline-flex items-center justify-center transition active:scale-95"
              title="Ajustes del escáner (escena, motor, etiquetas)"
              aria-label="Abrir ajustes del escáner"
            >
              <SlidersHorizontal className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Camera Error / Loading Fallback */}
        {inputMode === 'camera' && !cameraActive && !isFrozen && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/92">
            {cameraError ? (
              <>
                <div className="w-16 h-16 rounded-3xl bg-red-500/15 border-2 border-red-500/30 flex items-center justify-center mb-4">
                  <CameraOff className="w-8 h-8 text-red-400" />
                </div>
                <p className="text-sm sm:text-base text-slate-200 max-w-md mb-5 leading-relaxed">
                  {cameraError}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => startCamera()}
                    className="min-h-13 inline-flex items-center gap-2 px-5 rounded-2xl btn-3d btn-3d-surface text-sm font-extrabold"
                  >
                    <RefreshCw className="w-5 h-5" />
                    Reintentar cámara
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-13 inline-flex items-center gap-2 px-5 rounded-2xl btn-3d btn-3d-cobalt text-sm font-extrabold"
                  >
                    <Upload className="w-5 h-5" />
                    Subir una foto
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-3 text-slate-300">
                <Loader2 className="w-10 h-10 animate-spin text-cyan-400" />
                <span className="text-base font-bold font-display">Iniciando cámara…</span>
              </div>
            )}
          </div>
        )}

        {inputMode === 'upload' && !uploadedImageUrl && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-b from-slate-900 to-slate-950">
            <div className="w-20 h-20 rounded-3xl bg-blue-500/20 border-2 border-blue-400/40 flex items-center justify-center mb-4">
              <Upload className="w-10 h-10 text-blue-400" />
            </div>
            <p className="text-xl font-black font-display text-white mb-1.5">
              Detecta objetos desde cualquier foto
            </p>
            <p className="text-sm text-slate-300 mb-6 max-w-sm">
              Elige una imagen de tu galería para reconocer más de 600 objetos y guardar su palabra en inglés.
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-14 inline-flex items-center gap-2.5 px-7 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-base shadow-lg"
            >
              <Upload className="w-5 h-5" />
              Elegir foto
            </button>
          </div>
        )}

        {/* Drag-to-Box Custom Region Layer (active on Frozen Frames & Uploaded Photos) */}
        {canDragSelect && mediaLayout && (
          <div
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onPointerCancel={() => setDragBox(null)}
            style={{
              left: `${mediaLayout.offsetX}px`,
              top: `${mediaLayout.offsetY}px`,
              width: `${mediaLayout.renderWidth}px`,
              height: `${mediaLayout.renderHeight}px`,
            }}
            className="absolute z-10 cursor-crosshair touch-none"
            aria-label="Arrastra para dibujar una caja alrededor de cualquier objeto"
            title="Arrastra una caja sobre cualquier objeto para identificarlo con MobileCLIP"
          >
            {dragBox && (
              <div
                style={{
                  left: `${Math.min(dragBox.startX, dragBox.currentX)}px`,
                  top: `${Math.min(dragBox.startY, dragBox.currentY)}px`,
                  width: `${Math.abs(dragBox.currentX - dragBox.startX)}px`,
                  height: `${Math.abs(dragBox.currentY - dragBox.startY)}px`,
                }}
                className="absolute border-[3px] border-dashed border-emerald-400 bg-emerald-400/20 rounded-xl pointer-events-none shadow-lg"
              >
                <span className="absolute -top-8 left-0 px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 text-xs font-extrabold whitespace-nowrap shadow">
                  Suelta para identificar (CLIP)
                </span>
              </div>
            )}
          </div>
        )}

        {/* Interactive Bounding Box Overlay */}
        {mediaLayout &&
          detections.length > 0 &&
          ((inputMode === 'camera' && (cameraActive || isFrozen)) ||
            (inputMode === 'upload' && Boolean(uploadedImageUrl))) && (
            <div className="absolute inset-0 z-20 pointer-events-none">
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
                    className="absolute pointer-events-auto border-[3px] rounded-xl transition hover:bg-white/15 focus:outline-none group cursor-pointer"
                    title={
                      boxesOnlyMode
                        ? `Toca la caja #${index + 1} para identificar con MobileCLIP`
                        : `Toca para revisar y guardar "${dict.word}"`
                    }
                  >
                    <span
                      style={{ backgroundColor: color }}
                      className="absolute -top-8 left-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-extrabold text-white shadow-md whitespace-nowrap"
                    >
                      {boxesOnlyMode ? (
                        <>
                          <span>#{index + 1}</span>
                          <span className="opacity-95 font-semibold hidden sm:inline">
                            · Toca para identificar
                          </span>
                          <Crosshair className="w-3.5 h-3.5" />
                        </>
                      ) : (
                        <>
                          <span>{dict.word}</span>
                          {dict.spanish && (
                            <span className="opacity-90 font-normal hidden sm:inline">
                              · {dict.spanish.split('/')[0].trim()}
                            </span>
                          )}
                          <span className="opacity-85">{Math.round(obj.score * 100)}%</span>
                          <Plus className="w-3.5 h-3.5" />
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

        {/* Scanning / Refining Indicator */}
        {(isScanningPhoto || isIdentifying) && (
          <div className="absolute top-16 right-3 z-30 inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-slate-950/90 border border-cyan-400/40 text-cyan-200 text-xs font-bold backdrop-blur-md shadow-lg">
            <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
            {isIdentifying ? 'Identificando con MobileCLIP…' : 'Detectando objetos…'}
          </div>
        )}

        {/* Frozen Badge */}
        {isFrozen && inputMode === 'camera' && (
          <div className="absolute top-16 left-3 z-30 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-2xl bg-amber-400 text-amber-950 text-xs font-black shadow-lg">
            <Pause className="w-3.5 h-3.5 fill-amber-950" />
            CONGELADO · Toca una caja o arrastra
          </div>
        )}

        {/* Thumb-Zone Native Camera Controls (Bottom of Viewfinder) */}
        <div className="absolute bottom-3.5 inset-x-3.5 z-30 flex items-center justify-between gap-2.5 pointer-events-none">
          {inputMode === 'camera' && cameraActive ? (
            <>
              {/* Flip Camera (>= 52x52px) */}
              <button
                type="button"
                onClick={() => {
                  if (cameras.length > 1) {
                    const idx = cameras.findIndex((c) => c.deviceId === selectedDeviceId);
                    const nextCam = cameras[(idx + 1) % cameras.length];
                    if (nextCam) {
                      selectedDeviceIdRef.current = nextCam.deviceId;
                      setSelectedDeviceId(nextCam.deviceId);
                      startCamera(nextCam.deviceId);
                      return;
                    }
                  }
                  selectedDeviceIdRef.current = '';
                  setSelectedDeviceId('');
                  setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
                }}
                className="pointer-events-auto w-13 h-13 sm:w-auto sm:px-4 rounded-2xl bg-slate-950/80 hover:bg-slate-900 text-white border border-white/20 backdrop-blur-md shadow-lg inline-flex items-center justify-center gap-2 font-display font-extrabold text-sm transition active:scale-95"
                title={cameras.length > 1 ? 'Cambiar a siguiente cámara' : 'Voltear cámara'}
                aria-label="Voltear cámara"
              >
                <SwitchCamera className="w-6 h-6" />
                <span className="hidden sm:inline">Voltear</span>
              </button>

              {/* Hero Shutter Button: Congelar / Reanudar (>= 56px height) */}
              <button
                type="button"
                onClick={handleToggleFreeze}
                className={`pointer-events-auto min-h-14 px-6 rounded-full font-display font-black text-sm sm:text-base shadow-xl inline-flex items-center justify-center gap-2 btn-3d ${
                  isFrozen ? 'btn-3d-jungle' : 'btn-3d-coral'
                }`}
              >
                {isFrozen ? (
                  <>
                    <Play className="w-5 h-5 fill-current" />
                    Reanudar
                  </>
                ) : (
                  <>
                    <Pause className="w-5 h-5 fill-current" />
                    Congelar
                  </>
                )}
              </button>

              {/* Identify Center CLIP (>= 52px height) */}
              <button
                type="button"
                disabled={!canIdentifyCenter || isIdentifying}
                onClick={handleIdentifyCenter}
                className="pointer-events-auto min-h-13 px-4 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-xs sm:text-sm shadow-xl inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                title="Identificar el objeto del centro con MobileCLIP"
              >
                <Crosshair className="w-5 h-5 shrink-0" />
                <span className="hidden sm:inline">Identificar centro</span>
                <span className="sm:hidden">Centro</span>
              </button>
            </>
          ) : inputMode === 'upload' && uploadedImageUrl ? (
            <div className="w-full flex items-center justify-between gap-2.5 pointer-events-auto">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-13 inline-flex items-center gap-2 px-4 rounded-2xl bg-slate-950/85 hover:bg-slate-900 text-white text-sm font-extrabold font-display border border-white/20 backdrop-blur-md shadow-lg transition active:scale-95"
              >
                <Upload className="w-5 h-5" />
                Otra foto
              </button>
              <button
                type="button"
                disabled={!canIdentifyCenter || isIdentifying}
                onClick={handleIdentifyCenter}
                className="flex-1 sm:flex-none min-h-13 inline-flex items-center justify-center gap-2 px-5 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-sm shadow-xl disabled:opacity-50"
              >
                <Crosshair className="w-5 h-5" />
                Identificar foto (CLIP)
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Detected Objects Quick-Tap Tray (Thumb-Friendly Chips) */}
      <div className="rounded-3xl bg-white dark:bg-[#131D31] border-2 border-slate-200 dark:border-[#22314D] p-4 shadow-sm">
        <div className="flex items-center justify-between mb-3 flex-wrap gap-1.5">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            {boxesOnlyMode
              ? `Objetos detectados (${detections.length}) · Toca para identificar`
              : `Objetos detectados (${detections.length}) · Toca para guardar`}
          </h3>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
            ¿No aparece? Céntralo y toca <strong>Centro</strong>
          </span>
        </div>

        {detections.length === 0 ? (
          <div className="space-y-2.5">
            {modelStatus === 'ready' && rawHint ? (
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-slate-50 dark:bg-[#0B1220]/80 border-2 border-slate-200 dark:border-[#22314D] text-sm">
                <div className="flex items-center gap-2 flex-wrap">
                  {boxesOnlyMode ? (
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      Caja detectada con baja confianza — tócala para identificar con MobileCLIP
                    </span>
                  ) : (
                    <>
                      <span className="text-slate-500 dark:text-slate-400">Coincidencia cercana:</span>
                      <span className="font-extrabold text-slate-900 dark:text-white">
                        {lookupDictionaryEntry(rawHint.label).word}
                      </span>
                      {lookupDictionaryEntry(rawHint.label).spanish && (
                        <span className="font-semibold text-blue-600 dark:text-blue-400">
                          ({lookupDictionaryEntry(rawHint.label).spanish.split('/')[0].trim()})
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">
                        {Math.round(rawHint.score * 100)}%
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {rawHint.reason === 'below-threshold'
                          ? `· debajo de ${Math.round(minConfidence * 100)}%`
                          : rawHint.reason === 'filtered-broad'
                            ? '· oculta por filtro general'
                            : '· confirmando… mantén firme'}
                      </span>
                    </>
                  )}
                </div>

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
                  className="min-h-12 inline-flex items-center gap-2 px-4 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-sm"
                >
                  {boxesOnlyMode ? (
                    <>
                      <Crosshair className="w-4 h-4" />
                      Identificar caja
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      Usar igual
                    </>
                  )}
                </button>
              </div>
            ) : (
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {modelStatus !== 'ready'
                  ? 'Cargando detector YOLOv8s Open Images (601 clases)…'
                  : 'Aún no se ven objetos. Aléjate un poco con buena luz, o centra un objeto en el recuadro y toca "Centro".'}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2.5">
            {detections.map((obj, idx) => {
              const dict = lookupDictionaryEntry(obj.label);
              const color = BOX_COLORS[idx % BOX_COLORS.length];
              return (
                <button
                  key={obj.id}
                  type="button"
                  onClick={() => handleSelectDetection(obj)}
                  className="min-h-12 inline-flex items-center gap-2.5 px-4 py-2 rounded-2xl btn-3d btn-3d-surface text-sm font-bold group"
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 ring-2 ring-white dark:ring-slate-900"
                    style={{ backgroundColor: color }}
                  />
                  {boxesOnlyMode ? (
                    <>
                      <span className="font-extrabold text-slate-900 dark:text-white">
                        Objeto #{idx + 1}
                      </span>
                      <span className="text-xs font-bold text-cyan-700 dark:text-cyan-400">
                        Identificar
                      </span>
                      <Crosshair className="w-4 h-4 text-blue-600 dark:text-blue-400 group-hover:scale-110 transition" />
                    </>
                  ) : (
                    <>
                      <span className="font-extrabold text-slate-900 dark:text-white">
                        {dict.word}
                      </span>
                      {dict.spanish && (
                        <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                          ({dict.spanish.split('/')[0].trim()})
                        </span>
                      )}
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {Math.round(obj.score * 100)}%
                      </span>
                      <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400 group-hover:scale-110 transition" />
                    </>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Scanner Settings Bottom Sheet */}
      {showControls && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/75 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Ajustes del escáner"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowControls(false);
          }}
        >
          <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#131D31] border-t-2 sm:border-2 border-slate-200 dark:border-[#22314D] shadow-2xl max-h-[88vh] flex flex-col overflow-hidden animate-sheet-up">
            {/* Drag Handle */}
            <div className="sm:hidden flex justify-center pt-3 pb-1 shrink-0">
              <span className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b-2 border-slate-100 dark:border-[#1E2C47] shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-cyan-100 dark:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 flex items-center justify-center">
                  <SlidersHorizontal className="w-5 h-5" />
                </div>
                <h2 className="text-lg sm:text-xl font-black font-display text-slate-900 dark:text-white">
                  Ajustes del Escáner
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowControls(false)}
                className="w-12 h-12 rounded-2xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                aria-label="Cerrar ajustes"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Sheet Body */}
            <div className="overflow-y-auto flex-1 p-5 space-y-5">
              {/* 1. Scene / Room Pack for MobileCLIP */}
              <div className="space-y-2.5">
                <p className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Escena o habitación (Vocabulario MobileCLIP)
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  {SCENE_OPTIONS.map((opt) => {
                    const active = sceneContext === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSceneContext(opt.value)}
                        className={`min-h-12 px-3.5 py-2.5 rounded-2xl border-2 text-left text-sm font-bold inline-flex items-center gap-2 transition active:scale-95 ${
                          active
                            ? 'bg-blue-50 dark:bg-blue-500/20 border-blue-500 text-blue-800 dark:text-blue-200 shadow-sm'
                            : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300 hover:border-blue-300'
                        }`}
                      >
                        <span className="text-base">{opt.emoji}</span>
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Boxes Only vs Live Labels */}
              <div className="space-y-2.5">
                <p className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Visualización en el visor
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    aria-pressed={boxesOnlyMode}
                    onClick={() => {
                      trackerRef.current.reset();
                      setBoxesOnlyMode(true);
                    }}
                    className={`min-h-14 p-3.5 rounded-2xl border-2 text-left transition active:scale-95 ${
                      boxesOnlyMode
                        ? 'bg-cyan-50 dark:bg-cyan-500/20 border-cyan-500 text-cyan-900 dark:text-cyan-200'
                        : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-extrabold text-sm">
                      <EyeOff className="w-4 h-4 shrink-0" />
                      Solo cajas
                    </div>
                    <p className="text-xs opacity-80 mt-1">
                      Identifica con MobileCLIP al tocar
                    </p>
                  </button>

                  <button
                    type="button"
                    aria-pressed={!boxesOnlyMode}
                    onClick={() => {
                      trackerRef.current.reset();
                      setBoxesOnlyMode(false);
                    }}
                    className={`min-h-14 p-3.5 rounded-2xl border-2 text-left transition active:scale-95 ${
                      !boxesOnlyMode
                        ? 'bg-cyan-50 dark:bg-cyan-500/20 border-cyan-500 text-cyan-900 dark:text-cyan-200'
                        : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-extrabold text-sm">
                      <Eye className="w-4 h-4 shrink-0" />
                      Etiquetas en vivo
                    </div>
                    <p className="text-xs opacity-80 mt-1">
                      Muestra nombres del detector
                    </p>
                  </button>
                </div>
              </div>

              {/* 3. Detection Model Engine */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Motor de detección IA
                  </p>
                  {modelStatus === 'ready' && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] font-extrabold">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      {engine === 'yolo-oiv7'
                        ? modelBackend === 'webgpu'
                          ? 'WebGPU activo'
                          : 'WASM activo'
                        : 'MediaPipe listo'}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (engine === 'yolo-oiv7') return;
                      setEngine('yolo-oiv7' as DetectorEngine);
                      setDetections([]);
                      setRawHint(null);
                      trackerRef.current.reset();
                      frozenLiveTracksRef.current = [];
                    }}
                    className={`min-h-14 p-3.5 rounded-2xl border-2 text-left transition active:scale-95 ${
                      engine === 'yolo-oiv7'
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-500 text-emerald-900 dark:text-emerald-200'
                        : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="font-extrabold text-sm">YOLOv8s Open Images</div>
                    <p className="text-xs opacity-80 mt-0.5">601 objetos · Mayor precisión</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (engine === 'mediapipe') return;
                      setEngine('mediapipe' as DetectorEngine);
                      setDetections([]);
                      setRawHint(null);
                      trackerRef.current.reset();
                      frozenLiveTracksRef.current = [];
                    }}
                    className={`min-h-14 p-3.5 rounded-2xl border-2 text-left transition active:scale-95 ${
                      engine === 'mediapipe'
                        ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-500 text-emerald-900 dark:text-emerald-200'
                        : 'bg-slate-50 dark:bg-[#0B1220] border-slate-200 dark:border-[#22314D] text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <div className="font-extrabold text-sm">MediaPipe Rápido</div>
                    <p className="text-xs opacity-80 mt-0.5">80 objetos · Más ligero</p>
                  </button>
                </div>
              </div>
            </div>

            {/* Sticky Done Button */}
            <div className="px-5 py-3.5 pb-safe border-t-2 border-slate-100 dark:border-[#1E2C47] shrink-0">
              <button
                type="button"
                onClick={() => setShowControls(false)}
                className="w-full min-h-13 rounded-2xl btn-3d btn-3d-cobalt font-display font-extrabold text-base"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Saved Toast Notification */}
      {toast && (
        <div className="fixed bottom-24 md:bottom-6 right-4 sm:right-6 left-4 sm:left-auto z-40 inline-flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-2xl bg-emerald-600 dark:bg-emerald-500 text-white dark:text-emerald-950 font-display font-extrabold text-sm shadow-2xl animate-pop-in">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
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
