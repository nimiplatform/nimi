import { NIMI_PRESENTATION_ASSET_MAX_BYTES } from '@nimiplatform/kit/core/sdk-contract';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { createElectronCapabilityUnavailableError } from './errors.js';
import { canonicalElectronPathCandidate } from './paths.js';
import {
  assetTooLarge,
  invalidPath,
  invalidPayload,
  operationTimedOut,
  parseContentFormat,
  type AvatarContentFormat,
} from './agent-center-contract.js';
import { sha256 } from './agent-center-paths.js';
import type { NimiElectronStandardShellHost } from './types.js';

const AVATAR_MATERIAL_READ_TIMEOUT_MS = 30_000;

function materialTooLarge(command: string, limit: number) {
  const limitMiB = limit / (1024 * 1024);
  return assetTooLarge(command, `Choose a file of ${limitMiB} MiB or smaller.`);
}

export async function importAvatarAsset(
  host: NimiElectronStandardShellHost | undefined,
  payload: Readonly<Record<string, unknown>>,
  command: string,
) {
  const kind = parseContentFormat(payload.contentFormat, command);
  const source = await selectAvatarMaterial(host, kind, command);
  if (!source) return null;
  const metadata = await stat(source);
  const extension = path.extname(source).toLowerCase();
  const expected = kind === 'live2d' ? '.zip' : '.' + kind;
  if (!metadata.isFile() || extension !== expected) {
    throw invalidPayload(command, `Expected a selected ${expected} file.`);
  }
  const role = kind === 'vrma' ? 'motion' : 'avatar';
  const limit = NIMI_PRESENTATION_ASSET_MAX_BYTES[role];
  if (metadata.size > limit) throw materialTooLarge(command, limit);
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new DOMException('Avatar material read timed out', 'TimeoutError'));
  }, AVATAR_MATERIAL_READ_TIMEOUT_MS);
  let content: Buffer;
  try {
    // The file can grow after stat. The inclusive end exposes one byte past the limit.
    content = await buffer(createReadStream(source, { end: limit, signal: controller.signal }));
  } catch (error) {
    if (controller.signal.aborted) {
      throw operationTimedOut(
        command,
        `Avatar material read exceeded ${AVATAR_MATERIAL_READ_TIMEOUT_MS}ms and was canceled.`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (content.byteLength > limit) throw materialTooLarge(command, limit);
  if (content.byteLength === 0) throw invalidPayload(command, 'The selected avatar file is empty.');
  const digest = sha256(content);
  return {
    role,
    fileName: path.basename(source),
    mediaType: kind === 'live2d' ? 'application/zip' : 'model/gltf-binary',
    content: Uint8Array.from(content),
    sha256: digest,
    custodyRef: `agent-center-import-custody:${digest.slice(0, 24)}`,
    contentFormat: kind,
  };
}

async function selectAvatarMaterial(
  host: NimiElectronStandardShellHost | undefined,
  kind: AvatarContentFormat,
  command: string,
): Promise<string | null> {
  const openFileDialog = host?.openFileDialog;
  if (!openFileDialog) throw createElectronCapabilityUnavailableError(command);
  const result = await openFileDialog({
    kind: 'file',
    title: kind === 'live2d' ? 'Select Live2D package' : 'Select ' + kind.toUpperCase() + ' file',
    filters: kind !== 'live2d'
      ? [{ name: kind.toUpperCase(), extensions: [kind] }]
      : [{ name: 'Live2D package', extensions: ['zip'] }],
    multiple: false,
  });
  if (result.canceled || result.paths.length === 0) return null;
  if (result.paths.length !== 1 || !result.paths[0]?.trim()) {
    throw invalidPayload(command, 'Agent Center native selection must return exactly one file.');
  }
  const raw = path.resolve(result.paths[0]);
  const metadata = await lstat(raw).catch(() => undefined);
  if (!metadata || metadata.isSymbolicLink() || !metadata.isFile()) {
    throw invalidPath(command, 'Selected Avatar material is missing or is not a regular file.');
  }
  try {
    return await canonicalElectronPathCandidate(raw);
  } catch {
    throw invalidPath(command, 'Selected Avatar material could not be resolved.');
  }
}
