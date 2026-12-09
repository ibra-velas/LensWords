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
          {modelStatus === 'loading' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {engine === 'yolo-oiv7' ? 'Loading YOLOv8s (601)…' : 'Loading MediaPipe…'}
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
            aria-expanded={showControls}
            onClick={() => setShowControls((v) => !v)}
            className={`p-2 rounded-xl border transition ${
              showControls
                ? 'bg-slate-800 border-indigo-500 text-indigo-300'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
            }`}
            title="Scanner settings (model, room, labels)"
            aria-label="Toggle scanner settings"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Collapsible Scanner Settings Drawer */}
      {showControls && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 rounded-2xl bg-slate-900 border border-slate-800">
          <select
            aria-label="Object detection model"
            value={engine}
            onChange={(e) => {
              const next = e.target.value as DetectorEngine;
              setEngine(next);
              setDetections([]);
              setRawHint(null);
              trackerRef.current.reset();
              frozenLiveTracksRef.current = [];
            }}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-medium text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            <option value="yolo-oiv7">YOLOv8s Open Images (601 · 640px)</option>
            <option value="mediapipe">MediaPipe Fast (80)</option>
          </select>

          {modelStatus === 'ready' && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              {engine === 'yolo-oiv7'
                ? `YOLOv8s-OIV7 (${modelBackend === 'webgpu' ? 'WebGPU' : 'WASM'})`
                : 'MediaPipe Ready'}
            </span>
          )}

          <select
            aria-label="Room or scene context for MobileCLIP"
            value={sceneContext}
            onChange={(e) => setSceneContext(e.target.value as SceneContext)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-medium text-slate-200 focus:outline-none focus:border-indigo-500"
            title="Filter MobileCLIP vocabulary to the room or scene you are scanning"
          >
            <option value="all">Room: All (321)</option>
            <option value="desk">Room: Desk &amp; Tech</option>
            <option value="barber">Room: Barber &amp; Beauty</option>
            <option value="kitchen">Room: Kitchen &amp; Food</option>
            <option value="home">Room: Home &amp; Tools</option>
            <option value="personal">Room: Personal</option>
            <option value="outdoors">Room: Outdoors</option>
          </select>

          <button
            type="button"
            aria-pressed={boxesOnlyMode}
            onClick={() => {
              trackerRef.current.reset();
              setBoxesOnlyMode((v) => !v);
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-medium transition ${
              boxesOnlyMode
                ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200 hover:bg-indigo-500/30'
                : 'bg-slate-950 border-slate-700 text-slate-300 hover:text-white'
            }`}
            title={
              boxesOnlyMode
                ? 'Boxes Only: hides live labels and identifies with MobileCLIP when you tap a box'
                : 'Live Labels: shows detector guesses live on boxes'
            }
          >
            {boxesOnlyMode ? (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                Boxes Only
              </>
            ) : (
              <>
                <Eye className="w-3.5 h-3.5" />
                Live Labels
              </>
            )}
          </button>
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
            aria-label="Drag to draw a custom box around any object"
            title="Drag a box around any object to identify it with MobileCLIP"
          >
            {dragBox && (
              <div
                style={{
                  left: `${Math.min(dragBox.startX, dragBox.currentX)}px`,
                  top: `${Math.min(dragBox.startY, dragBox.currentY)}px`,
                  width: `${Math.abs(dragBox.currentX - dragBox.startX)}px`,
                  height: `${Math.abs(dragBox.currentY - dragBox.startY)}px`,
                }}
                className="absolute border-2 border-dashed border-emerald-400 bg-emerald-400/15 rounded-lg pointer-events-none shadow-lg"
              >
                <span className="absolute -top-6 left-0 px-2 py-0.5 rounded bg-emerald-500 text-slate-950 text-[11px] font-bold whitespace-nowrap shadow">
                  Release to identify (CLIP)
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
                    className="absolute pointer-events-auto border-2 rounded-lg transition hover:bg-white/10 focus:outline-none group cursor-pointer"
                    title={
                      boxesOnlyMode
                        ? `Tap box #${index + 1} to identify with MobileCLIP`
                        : `Tap to refine & save "${dict.word}"`
                    }
                  >
                    <span
                      style={{ backgroundColor: color }}
                      className="absolute -top-7 left-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold text-white shadow whitespace-nowrap"
                    >
                      {boxesOnlyMode ? (
                        <>
                          <span>#{index + 1}</span>
                          <span className="opacity-90 font-normal hidden sm:inline">
                            · Tap to identify
                          </span>
                          <Crosshair className="w-3 h-3 ml-0.5" />
                        </>
                      ) : (
                        <>
                          <span>{dict.word}</span>
                          {dict.spanish && (
                            <span className="opacity-85 font-normal hidden sm:inline">
                              · {dict.spanish.split('/')[0].trim()}
                            </span>
                          )}
                          <span className="opacity-80">{Math.round(obj.score * 100)}%</span>
                          <Plus className="w-3.5 h-3.5 ml-0.5" />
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
          <div className="absolute top-3 right-3 z-30 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/85 text-indigo-300 text-xs font-medium backdrop-blur">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {isIdentifying ? 'Refining with MobileCLIP…' : 'Detecting objects…'}
          </div>
        )}

        {/* Frozen Badge */}
        {isFrozen && inputMode === 'camera' && (
          <div className="absolute top-3 left-3 z-30 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500 text-slate-950 text-xs font-bold shadow">
            <Pause className="w-3.5 h-3.5" />
            FRAME FROZEN — Tap a box or drag to select any object
          </div>
        )}

        {/* Camera / Photo Action Controls */}
        <div className="absolute bottom-3 inset-x-3 z-30 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
          {inputMode === 'camera' && cameraActive ? (
            <>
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
                className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950/80 hover:bg-slate-900 text-white text-xs font-medium border border-slate-700/80 backdrop-blur transition"
                title={cameras.length > 1 ? 'Switch to next camera' : 'Flip front/back camera'}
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
                  title="Identify the centered object using MobileCLIP zero-shot AI"
                >
                  <Crosshair className="w-4 h-4" />
                  Identify Center (CLIP)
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
                Identify Whole Photo (CLIP)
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
            {boxesOnlyMode
              ? `Detected Boxes (${detections.length}) — Tap to Identify with CLIP`
              : `Detected Objects (${detections.length}) — Tap to Refine & Save`}
          </h3>
          <span className="text-xs text-slate-500">
            Object not listed? Center it & tap <strong>Identify Center (CLIP)</strong>
          </span>
        </div>

        {detections.length === 0 ? (
          <div className="space-y-2.5">
            {modelStatus === 'ready' && rawHint ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  {boxesOnlyMode ? (
                    <span className="text-slate-300">
                      Low-confidence box spotted — tap to identify with MobileCLIP
                    </span>
                  ) : (
                    <>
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
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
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
                    {boxesOnlyMode ? (
                      <>
                        <Crosshair className="w-3.5 h-3.5" />
                        Identify box
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        Use anyway
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">
                {modelStatus !== 'ready'
                  ? 'Loading YOLOv8s Open Images (601 classes)…'
                  : 'No objects seen yet. Move back slightly in good lighting, or center an item in the dashed box and tap "Identify Center (CLIP)".'}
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
                  {boxesOnlyMode ? (
                    <>
                      <span className="font-semibold text-white">Object #{idx + 1}</span>
                      <span className="text-xs text-indigo-300">Tap to identify</span>
                      <Crosshair className="w-3.5 h-3.5 text-indigo-400 group-hover:scale-110 transition" />
                    </>
                  ) : (
                    <>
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
                    </>
                  )}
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
