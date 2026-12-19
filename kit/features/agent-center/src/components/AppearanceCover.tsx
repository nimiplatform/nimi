import { useEffect, useRef, useState } from 'react';
import { Expand } from 'lucide-react';
import { OverlayShell } from '@nimiplatform/kit/ui';
import type { AgentCenterSession } from '../types.js';

type Cover = {
  session: AgentCenterSession;
  ref: string;
  name: string;
  motionRef?: string;
  motionName?: string;
  image?: Blob | null;
  url?: string;
};

export function useWorkCover(session: AgentCenterSession, ref?: string | null, motionRef?: string | null) {
  const [cover, setCover] = useState<Cover>();
  const coverRef = useRef<Cover | undefined>(undefined);
  const urlRef = useRef<string | undefined>(undefined);
  const replaceUrl = (nextUrl: string | undefined) => {
    if (urlRef.current && urlRef.current !== nextUrl) {
      URL.revokeObjectURL(urlRef.current);
    }
    urlRef.current = nextUrl;
  };
  useEffect(() => {
    if (!ref || !session.appearance.readWorkSummary) {
      replaceUrl(undefined);
      coverRef.current = undefined;
      setCover(undefined);
      return;
    }
    let live = true;
    void session.appearance.readWorkSummary().then(result => {
      if (!live) return;
      if (!result) {
        replaceUrl(undefined);
        coverRef.current = undefined;
        setCover(undefined);
        return;
      }
      const prev = coverRef.current;
      const reuseUrl = prev && prev.session === session && prev.ref === result.assetRef && prev.image === result.image;
      const nextUrl = reuseUrl ? prev.url : result.image ? URL.createObjectURL(result.image) : undefined;
      replaceUrl(nextUrl);
      const nextCover: Cover = {
        session,
        ref: result.assetRef,
        name: result.fileName,
        image: result.image,
        url: nextUrl,
        motionName: result.motionName,
        motionRef: result.motionRef,
      };
      coverRef.current = nextCover;
      setCover(nextCover);
    }).catch(() => {
      // Availability of an optional cover does not determine playback eligibility.
      if (live) {
        replaceUrl(undefined);
        coverRef.current = undefined;
        setCover(undefined);
      }
    });
    return () => {
      live = false;
    };
  }, [session, ref, motionRef]);

  useEffect(() => () => {
    replaceUrl(undefined);
  }, []);

  return cover?.session === session && cover.ref === ref && cover.motionRef === (motionRef || undefined) ? cover : undefined;
}

export function AppearanceCover({ url, label, hint, close }: {
  url: string; label: string; hint: string; close: string;
}) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <>
    <button type="button" aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="group relative min-h-44 min-w-0 flex-[1_1_12rem] cursor-zoom-in overflow-hidden rounded-2xl bg-[var(--nimi-surface-panel)] focus-visible:outline-2 focus-visible:outline-[var(--nimi-action-primary-bg)]">
      <img alt="" src={url} draggable={false} onError={() => setFailed(true)}
        className="absolute inset-0 h-full max-h-80 w-full object-contain p-2" />
      <Expand aria-hidden="true" size={16} className="absolute bottom-3 right-3 text-[var(--nimi-text-secondary)] opacity-60 group-hover:opacity-100" />
    </button>
    <OverlayShell size="sm" title={label} open={open} onClose={() => setOpen(false)} closeLabel={close}>
      <img className="mx-auto max-h-[60vh] max-w-full object-contain" alt={label} src={url} />
      <p className="my-2 text-center text-sm text-[var(--nimi-text-secondary)]">{hint}</p>
    </OverlayShell>
  </>;
}
