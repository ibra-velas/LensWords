function getSourceDimensions(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): { width: number; height: number } {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  return { width: source.width, height: source.height };
}

function canvasToDataUrl(canvas: HTMLCanvasElement): string {
  const webp = canvas.toDataURL('image/webp', 0.8);
  if (webp.startsWith('data:image/webp')) {
    return webp;
  }
  return canvas.toDataURL('image/jpeg', 0.82);
}

/**
 * Crops a bounding box [x, y, width, height] from a video/image/canvas into a canvas
 * (usable for both 1,000-class refinement and thumbnail generation).
 */
export function cropObjectToCanvas(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  bbox: [number, number, number, number],
  maxEdge = 384
): HTMLCanvasElement | null {
  const { width: sourceWidth, height: sourceHeight } = getSourceDimensions(source);
  if (!sourceWidth || !sourceHeight) return null;

  const [rawX, rawY, rawW, rawH] = bbox;
  const padX = rawW * 0.15;
  const padY = rawH * 0.15;

  const sx = Math.max(0, Math.floor(rawX - padX));
  const sy = Math.max(0, Math.floor(rawY - padY));
  const sw = Math.min(sourceWidth - sx, Math.ceil(rawW + padX * 2));
  const sh = Math.min(sourceHeight - sy, Math.ceil(rawH + padY * 2));

  if (sw <= 2 || sh <= 2) return null;

  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const targetW = Math.max(1, Math.round(sw * scale));
  const targetH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);
  return canvas;
}

/**
 * Crops the central square region (default 70% of the shortest edge) for
 * 1,000-class "Identify Center" recognition.
 */
export function cropCenterToCanvas(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  fraction = 0.7,
  maxEdge = 384
): { canvas: HTMLCanvasElement; dataUrl: string } | null {
  const { width: sourceWidth, height: sourceHeight } = getSourceDimensions(source);
  if (!sourceWidth || !sourceHeight) return null;

  const side = Math.round(Math.min(sourceWidth, sourceHeight) * fraction);
  const sx = Math.max(0, Math.floor((sourceWidth - side) / 2));
  const sy = Math.max(0, Math.floor((sourceHeight - side) / 2));

  const scale = Math.min(1, maxEdge / Math.max(side, 1));
  const target = Math.max(1, Math.round(side * scale));

  const canvas = document.createElement('canvas');
  canvas.width = target;
  canvas.height = target;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(source, sx, sy, side, side, 0, 0, target, target);
  return { canvas, dataUrl: canvasToDataUrl(canvas) };
}

export function cropObjectThumbnail(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  bbox: [number, number, number, number],
  maxEdge = 320
): string {
  const canvas = cropObjectToCanvas(source, bbox, maxEdge);
  return canvas ? canvasToDataUrl(canvas) : '';
}

export function canvasToThumbnailDataUrl(canvas: HTMLCanvasElement): string {
  return canvasToDataUrl(canvas);
}

/**
 * Captures the full video frame onto an offscreen canvas so Freeze Frame can hold a crisp still image.
 */
export function snapshotVideoToCanvas(video: HTMLVideoElement): HTMLCanvasElement | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}
