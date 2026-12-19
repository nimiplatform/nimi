import { useEffect, useRef, useState } from 'react';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import { isPreviewableImageMediaType } from '../../src-electron/shared/media-types.ts';
import { readPicture, receivedFile } from './file-exchange.js';
import { useI18n } from '../i18n.js';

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
