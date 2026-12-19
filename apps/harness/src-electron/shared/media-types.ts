const EXTENSION_TO_MEDIA_TYPE: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
  '.toml': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/plain',
  '.jsx': 'text/plain',
  '.py': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.sh': 'text/plain',
  '.css': 'text/plain',
  '.html': 'text/html',
  '.xml': 'text/plain',
  '.sql': 'text/plain',
  '.log': 'text/plain',
};

const MEDIA_TYPE_TO_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
  'video/webm': 'webm',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
};

const PREVIEWABLE_IMAGE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

function fileExtension(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

const OVERRIDABLE_BROWSER_MEDIA_TYPES = new Set([
  '',
  'application/octet-stream',
  'application/vnd.ms-excel',
  'application/x-zip-compressed',
  'application/x-zip',
  'text/x-markdown',
  'audio/x-wav',
  'audio/wave',
  'audio/x-flac',
]);

export function mediaTypeForFileName(fileName: string, fallbackMediaType?: string): string {
  const trimmed = fallbackMediaType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (trimmed && !OVERRIDABLE_BROWSER_MEDIA_TYPES.has(trimmed)) return trimmed;
  const mapped = EXTENSION_TO_MEDIA_TYPE[fileExtension(fileName)];
  if (mapped) return mapped;
  return trimmed || 'application/octet-stream';
}

export function extensionForMediaType(mediaType?: string): string {
  const normalized = mediaType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return MEDIA_TYPE_TO_EXTENSION[normalized] ?? 'bin';
}

export function isPreviewableImageMediaType(mediaType?: string): boolean {
  const normalized = mediaType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return PREVIEWABLE_IMAGE_MEDIA_TYPES.has(normalized);
}
