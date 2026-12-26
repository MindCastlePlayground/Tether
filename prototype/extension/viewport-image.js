// The browser captures only the authorized tab's current surface. Resize
// before crossing native messaging, excluding any non-overlay scrollbars.
export async function viewportJpeg(data, size, maxBytes) {
  const { width, height, sourceWidth, sourceHeight, left } = size;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 1280) ||
      ![sourceWidth, sourceHeight].every(n => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(left) || left < 0) throw Error('invalid_request');
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  try {
    const w = Math.min(image.width, sourceWidth), h = Math.min(image.height, sourceHeight);
    const x = Math.min(left, image.width - w);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.drawImage(image, x, 0, w, h, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    if (blob.type !== 'image/jpeg' || Math.ceil(blob.size / 3) * 4 > maxBytes) throw Error('payload_too_large');
    const out = new Uint8Array(await blob.arrayBuffer());
    let encoded = '';
    for (let i = 0; i < out.length; i += 16384) encoded += String.fromCharCode(...out.subarray(i, i + 16384));
    return btoa(encoded);
  } finally { image.close(); }
}
