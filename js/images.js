// Preparing uploaded pictures: shrunk to a sensible size and re-encoded, which
// also drops hidden details such as where a photo was taken.

const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_SIDE = 1600;

/** @returns {Promise<{ src: string, w: number, h: number }>} */
export async function readImage(file) {
  if (!ACCEPTED.includes(file.type)) throw new Error('Choose a PNG, JPEG, WebP or GIF picture.');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('That picture couldn’t be read.');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  const w = (canvas.width = Math.max(1, Math.round(bitmap.width * scale)));
  const h = (canvas.height = Math.max(1, Math.round(bitmap.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  // PNG only when there is transparency to keep. JPEG is far smaller for photos.
  const clear = file.type !== 'image/jpeg' && hasTransparency(ctx.getImageData(0, 0, w, h).data);
  return { src: clear ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85), w, h };
}

function hasTransparency(pixels) {
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) return true;
  return false;
}
