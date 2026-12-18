// The embedded still is a file cover. Never pick an arbitrary model texture,
// fetch a URI, or start a renderer in order to show Appearance.
export function workCover(bytes: Uint8Array, format: string, mediaType: string): Blob | null {
  if (format === 'image') return raster(bytes, mediaType);
  if (format !== 'vrm' && format !== 'glb') return null;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 28 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
    || header.getUint32(8, true) !== bytes.length || header.getUint32(16, true) !== 0x4e4f534a) return null;
  const bin = 20 + header.getUint32(12, true);
  if (bin + 8 > bytes.length || header.getUint32(bin + 4, true) !== 0x004e4942
    || bin + 8 + header.getUint32(bin, true) !== bytes.length) return null;
  let doc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, bin)));
  } catch { return null; }
  if (!Array.isArray(doc?.images) || !Array.isArray(doc.bufferViews)) return null;
  const index = format === 'vrm' ? doc.extensions?.VRMC_vrm?.meta?.thumbnailImage
    : doc.images.findIndex((image: { name?: string } | null) => image?.name === 'thumbnail');
  const image = Number.isSafeInteger(index) && doc.images[index];
  if (!image || image.uri !== undefined || !Number.isSafeInteger(image.bufferView)) return null;
  const view = doc.bufferViews[image.bufferView];
  if (view?.buffer !== 0) return null;
  const offset = view.byteOffset ?? 0;
  const size = view.byteLength;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size <= 0
    || offset + size > bytes.length - bin - 8) return null;
  const start = bin + 8 + offset;
  return raster(bytes.subarray(start, start + size), image.mimeType);
}

function raster(bytes: Uint8Array, type: string) {
  const png = type === 'image/png' && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  const jpeg = type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return png || jpeg ? new Blob([Uint8Array.from(bytes)], { type }) : null;
}
