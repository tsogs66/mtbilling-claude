const DEFAULT_MAX_DIM = 1600;
const DEFAULT_QUALITY = 0.82;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = src;
  });
}

/**
 * Downscale a proof photo before upload so merchant phones stay under the
 * 6MB server cap while keeping receipt text readable.
 */
export async function compressImageFile(
  file: File,
  opts?: { maxDim?: number; quality?: number }
): Promise<string> {
  const maxDim = opts?.maxDim ?? DEFAULT_MAX_DIM;
  const quality = opts?.quality ?? DEFAULT_QUALITY;
  const original = await readFileAsDataUrl(file);
  if (typeof document === 'undefined') return original;

  try {
    const img = await loadImage(original);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return original;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (!ctx) return original;
    ctx.drawImage(img, 0, 0, tw, th);
    const jpeg = canvas.toDataURL('image/jpeg', quality);
    if (!jpeg.startsWith('data:image/jpeg')) return original;
    // Keep the original when compression did not actually shrink a small file.
    if (scale === 1 && jpeg.length >= original.length && file.size < 400_000) return original;
    return jpeg;
  } catch {
    return original;
  }
}
