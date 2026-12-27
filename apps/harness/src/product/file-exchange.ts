import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { Material } from '../../src-electron/shared/transfer.ts';
import {
  extensionForMediaType,
  isPreviewableImageMediaType,
  mediaTypeForFileName,
} from '../../src-electron/shared/media-types.ts';

export async function freezeMaterial(file: File): Promise<Material> {
  if (!file.size || file.size > 32 * 1024 * 1024) throw Error('1 B – 32 MiB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mediaType = mediaTypeForFileName(file.name, file.type);
  return { bytes, mediaType, label: file.name + ' · ' + file.size.toLocaleString() + ' B' };
}

export async function readPicture(scope: NimiAppScope, path: string, signal: AbortSignal) {
  const { asset, body } = await scope.client.storage.assets.read({ relativePath: path });
  if (!isPreviewableImageMediaType(asset.mediaType) || asset.sizeBytes < 1 || asset.sizeBytes > 32 * 1024 * 1024)
    throw Error('EXPECTED_IMAGE');
  const bytes = new Uint8Array(asset.sizeBytes);
  let offset = 0;
  for await (const chunk of body) {
    signal.throwIfAborted();
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== asset.sizeBytes) throw Error('INCOMPLETE_FILE');
  return { blob: await decodePicture(bytes, asset.mediaType), extension: extensionForMediaType(asset.mediaType) };
}

export async function decodePicture(bytes: Uint8Array<ArrayBuffer>, mimeType?: string) {
  const blob = new Blob([bytes], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  bitmap.close();
  return blob;
}

export async function receivedFile(scope: NimiAppScope, path: string, signal: AbortSignal) {
  const { asset, body } = await scope.client.storage.assets.read({ relativePath: path });
  if (!asset.sizeBytes || asset.sizeBytes > 32 * 1024 * 1024) throw Error('INVALID_RESULT');
  const chunks: BlobPart[] = [];
  for await (const chunk of body) {
    signal.throwIfAborted();
    chunks.push(new Uint8Array(chunk));
  }
  const blob = new Blob(chunks, { type: 'application/octet-stream' });
  if (blob.size !== asset.sizeBytes) throw Error('INCOMPLETE_FILE');
  return { blob, extension: extensionForMediaType(asset.mediaType) };
}
