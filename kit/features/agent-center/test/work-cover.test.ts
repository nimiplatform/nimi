import { describe, expect, it } from 'vitest';
import { workCover } from '../src/work-cover.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function sample({ thumbnail = true, external = false, offset = 4 } = {}) {
  const json = JSON.stringify({
    extensions: { VRMC_vrm: { meta: thumbnail ? { thumbnailImage: 1 } : {} } },
    images: [
      { name: 'Texture', mimeType: 'image/png', bufferView: 0 },
      { name: thumbnail ? 'thumbnail' : 'Clothing', mimeType: 'image/png', bufferView: 0,
        uri: external ? 'https://example.invalid/cover' : undefined },
    ],
    bufferViews: [{ buffer: 0, byteOffset: offset, byteLength: png.length }],
  });
  const doc = Buffer.from(json.padEnd(4 * Math.ceil(json.length / 4)));
  const file = Buffer.alloc(28 + doc.length + 4 + png.length);
  file.write('glTF');
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(file.length, 8);
  file.writeUInt32LE(doc.length, 12);
  file.write('JSON', 16);
  doc.copy(file, 20);
  file.writeUInt32LE(4 + png.length, 20 + doc.length);
  file.write('BIN', 24 + doc.length);
  png.copy(file, 32 + doc.length);
  return file;
}

describe('Appearance covers', () => {
  it.each(['glb', 'vrm'])('reads only the embedded %s portrait, never a texture, URI or invalid range', format => {
    const read = (bytes: Uint8Array) => workCover(bytes, format, 'model/gltf-binary');
    const original = sample();
    const view = Buffer.concat([Buffer.alloc(20), original]).subarray(20);
    expect(read(view)).toMatchObject({ size: png.length, type: 'image/png' });
    expect(read(sample({ thumbnail: false }))).toBeNull();
    expect(read(sample({ external: true }))).toBeNull();
    expect(read(sample({ offset: 8 }))).toBeNull();
    expect(read(original.subarray(0, original.length - 1))).toBeNull();
  });

  it('does not treat an archive, active content or a mislabeled image as a cover', () => {
    expect(workCover(png, 'image', 'image/png')).toMatchObject({ size: png.length });
    expect(workCover(png, 'live2d', 'image/png')).toBeNull();
    expect(workCover(Buffer.from('<svg/>'), 'image', 'image/png')).toBeNull();
    expect(workCover(png, 'image', 'image/jpeg')).toBeNull();
  });
});
