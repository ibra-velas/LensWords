/**
 * Crops a bounding box [x, y, width, height] from a video or image element,
 * adds 10% breathing room, scales to max 320px, and returns a lightweight WebP/JPEG data URL.
 */
export function cropObjectThumbnail(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  bbox: [number, number, number, number],
  maxEdge = 320
): string {
  const sourceWidth =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
        ? source.naturalWidth
        : source.width;

  const sourceHeight =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
        ? source.naturalHeight
        : source.height;

  if (!sourceWidth || !sourceHeight) return '';

  const [rawX, rawY, rawW, rawH] = bbox;
  const padX = rawW * 0.1;
  const padY = rawH * 0.1;

  const sx = Math.max(0, Math.floor(rawX - padX));
  const sy = Math.max(0, Math.floor(rawY - padY));
  const sw = Math.min(sourceWidth - sx, Math.ceil(rawW + padX * 2));
  const sh = Math.min(sourceHeight - sy, Math.ceil(rawH + padY * 2));

  if (sw <= 2 || sh <= 2) return '';

  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const targetW = Math.max(1, Math.round(sw * scale));
  const targetH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);

  // Prefer WebP for compact storage; fall back to JPEG if browser lacks WebP encoding
  const webp = canvas.toDataURL('image/webp', 0.78);
  if (webp.startsWith('data:image/webp')) {
    return webp;
  }
  return canvas.toDataURL('image/jpeg', 0.8);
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
