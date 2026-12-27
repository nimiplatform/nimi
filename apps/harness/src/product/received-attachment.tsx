import { useEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { isPreviewableImageMediaType, mediaTypeForFileName } from '../../src-electron/shared/media-types.ts';
import { decodePicture, readPicture, receivedFile } from './file-exchange.js';
import type { HarnessTranscriptEntry } from './harness-types.js';
import { useI18n } from '../i18n.js';

export function TaskAttachment({
  scope, session, file,
}: { scope: NimiAppScope; session: string; file: NonNullable<HarnessTranscriptEntry['workAttachments']>[number] }) {
  const [state, setState] = useState<'ready' | 'reading' | 'unavailable'>('ready');
  const [preview, setPreview] = useState<Blob>();
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const canPreview = isPreviewableImageMediaType(mediaTypeForFileName(file.displayName, file.mimeType));
  const zh = useI18n().locale === 'zh';
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setState('ready');
    const clear = () => setPreview(undefined);
    clear();
    scope.signal.addEventListener('abort', clear, { once: true });
    return () => {
      pending.current?.abort();
      scope.signal.removeEventListener('abort', clear);
    };
  }, [scope, session, file.artifactId]);

  useEffect(() => {
    if (!preview || !image.current || !dialog.current) return;
    const url = URL.createObjectURL(preview);
    image.current.src = url;
    dialog.current.showModal();
    return () => URL.revokeObjectURL(url);
  }, [preview]);

  async function read(action: 'save' | 'preview') {
    if (scope.signal.aborted) return;
    const ctrl = new AbortController();
    pending.current = ctrl;
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    setState('reading');
    try {
      const { attachment, content } = await window.nimiHarness.readWorkAttachment(session, file.artifactId);
      signal.throwIfAborted();
      if (action === 'preview') {
        const type = mediaTypeForFileName(attachment.displayName, attachment.mimeType);
        if (!isPreviewableImageMediaType(type)) throw Error('Image preview unavailable.');
        const decoded = await decodePicture(new Uint8Array(content), type);
        signal.throwIfAborted();
        setPreview(decoded);
        setState('ready');
        return;
      }
      const blob = new Blob([new Uint8Array(content)], { type: 'application/octet-stream' });
      const link = document.createElement('a');
      const name = attachment.displayName.replace(/[\\/:\x00-\x1f\u202a-\u202e\u2066-\u2069]/gu, '_');
      link.download = /\.(?:txt|md|pdf|docx?|xlsx?|pptx?|csv|json|png|jpe?g|gif|webp|zip)$/iu.test(name) ? name : name + '.bin';
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
      setState('ready');
    } catch {
      if (!signal.aborted) setState('unavailable');
    }
  }
  return (
    <div className="harness-exchange harness-exchange-result">
      {canPreview && (
        <button type="button" disabled={state === 'reading'} onClick={() => read('preview')}>
          {zh ? '预览图片' : 'Preview image'} · <bdi>{file.displayName}</bdi>
        </button>
      )}
      <button type="button" disabled={state === 'reading'} onClick={() => read('save')}
        aria-label={(zh ? '保存副本' : 'Save a copy') + ' · ' + file.displayName}>
        {state === 'reading' ? (zh ? '正在读取' : 'Reading') : (zh ? '保存副本' : 'Save a copy')}
        {!canPreview && <> · <bdi>{file.displayName}</bdi></>}
      </button>
      {preview && (
        <dialog ref={dialog} className="harness-exchange-dialog" aria-label={file.displayName}
          onClick={() => dialog.current?.close()} onClose={() => setPreview(undefined)}>
          <button type="button" aria-label={zh ? '关闭' : 'Close'}>×</button>
          <img ref={image} alt={file.displayName} />
        </dialog>
      )}
      {state === 'unavailable' && <span role="alert">{zh ? '文件不可用，请检查连接和任务权限。' : 'File unavailable. Check your connection and task access.'}</span>}
    </div>
  );
}

export function ReceivedAttachment({
  scope,
  session,
  id,
  source,
}: {
  scope: NimiAppScope;
  session: string;
  id: string;
  source?: string;
}) {
  const [url, setURL] = useState('');
  const [previewableImage, setPreviewableImage] = useState(false);
  const [extension, setExtension] = useState('');
  const { locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const signal = AbortSignal.any([scope.signal, ctrl.signal]);
    let objectUrl = '';
    const path = 'sessions/' + session + '/in/' + id;
    void scope.client.storage.assets
      .stat(path)
      .then(async (meta) => {
        signal.throwIfAborted();
        const isImage = isPreviewableImageMediaType(meta.mediaType);
        const { blob, extension } = isImage
          ? await readPicture(scope, path, signal)
          : await receivedFile(scope, path, signal);
        if (!signal.aborted) {
          setPreviewableImage(isImage);
          setExtension(extension);
          setURL((objectUrl = URL.createObjectURL(blob)));
        }
      })
      .catch(() => {
        if (!signal.aborted) setURL('unavailable');
      });
    return () => {
      ctrl.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [scope, session, id]);
  const label = source
    ? locale === 'zh'
      ? `查看 ${source} 的图片`
      : `View image from ${source}`
    : locale === 'zh'
      ? '查看应用返回的图片'
      : 'View image from app';
  const caption = source && (
    <strong>
      <bdi>{source}</bdi>
    </strong>
  );
  if (!url) return null;
  if (url === 'unavailable')
    return <p role="status">{locale === 'zh' ? '此结果无法预览。' : 'No preview available.'}</p>;
  if (!previewableImage)
    return (
      <div className="harness-exchange harness-exchange-result">
        {caption}
        <a href={url} download={`result-${id.slice(0, 8)}.${extension || 'bin'}`}>
          {locale === 'zh' ? '保存文件' : 'Save file'} · {(extension || 'bin').toUpperCase()}
        </a>
      </div>
    );
  const imageExt = extension || 'png';
  return (
    <div className="harness-exchange harness-exchange-result">
      {caption}
      <button type="button" onClick={() => dialog.current?.showModal()}>
        <img alt={label} src={url} style={{ maxHeight: 380, maxWidth: '100%' }} />
      </button>
      <a
        href={url}
        download={`report-${id.slice(0, 8)}.${imageExt}`}
        aria-label={
          source ? (locale === 'zh' ? `保存 ${source} 的图片` : `Save ${imageExt.toUpperCase()} from ${source}`) : undefined
        }
      >
        {locale === 'zh' ? '保存图片' : `Save ${imageExt.toUpperCase()}`}
      </a>
      <dialog
        ref={dialog}
        className="harness-exchange-dialog"
        aria-label={label}
        onClick={() => dialog.current?.close()}
      >
        <button type="button" aria-label={locale === 'zh' ? '关闭' : 'Close'}>
          ×
        </button>
        <img alt={label} src={url} />
      </dialog>
    </div>
  );
}
