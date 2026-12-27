import React, { useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { sourceCopy } from './source-copy.js';

export type SourceVoiceSample = {
  previewUrl: string;
  durationSec?: number | null;
  transcript?: string | null;
  previewText?: string | null;
};

const VOICE_WAVE_BAR_HEIGHTS = [4, 7, 11, 6, 9, 13, 8, 12, 5, 9, 11, 7, 10, 6];
const VOICE_WAVE_BAR_MAX_HEIGHT = 13;

function WorldCharacterVoicePill({
  locale,
  playing,
  progress,
  durationText,
  onToggle,
  compact = false,
}: {
  locale: 'zh' | 'en';
  playing: boolean;
  progress: number;
  durationText: string | null;
  onToggle: () => void;
  compact?: boolean;
}) {
  const copy = sourceCopy(locale);
  const label = playing
    ? copy.voicePause
    : copy.voicePlay;

  return (
    <span data-testid={compact ? 'world-character-sticky-voice' : 'world-character-hero-voice'} className="inline-flex min-w-0 items-center">
      <button
        type="button"
        data-testid={compact ? 'world-character-sticky-voice-play-button' : 'world-character-voice-play-button'}
        data-playing={playing ? 'true' : undefined}
        aria-label={label}
        aria-pressed={playing}
        onClick={onToggle}
        className={`group inline-flex min-w-0 items-center gap-2 rounded-[10px] bg-[var(--nimi-surface-panel)] pl-1.5 pr-2.5 ring-1 ring-[var(--nimi-border-subtle)] transition-[background-color,transform] hover:bg-[var(--nimi-surface-active)] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nimi-focus-ring-color)] ${compact ? 'h-7' : 'h-8'}`}
      >
        <span
          className={`grid shrink-0 place-items-center rounded-[7px] bg-[var(--nimi-text-primary)] text-[var(--nimi-surface-card)] transition-opacity group-hover:opacity-90 ${compact ? 'h-5 w-5' : 'h-[22px] w-[22px]'}`}
        >
          {playing ? (
            <Pause aria-hidden className="h-2.5 w-2.5" fill="currentColor" strokeWidth={0} />
          ) : (
            <Play aria-hidden className="ml-px h-2.5 w-2.5" fill="currentColor" strokeWidth={0} />
          )}
        </span>
        {!compact ? (
          <span aria-hidden="true" className="flex h-3.5 shrink-0 items-center gap-[2px]">
            {VOICE_WAVE_BAR_HEIGHTS.map((height, index) => {
              const threshold = (index + 1) / VOICE_WAVE_BAR_HEIGHTS.length;
              const elapsed = progress > 0 && threshold <= progress;
              const idleAlpha = 22 + Math.round((height / VOICE_WAVE_BAR_MAX_HEIGHT) * 26);
              return (
                <span
                  key={index}
                  className="char-voice-wave-bar w-[1.5px] rounded-full transition-colors duration-150"
                  style={{
                    height: `${height}px`,
                    transformOrigin: 'center',
                    background: elapsed || playing
                      ? elapsed
                        ? 'var(--nimi-text-primary)'
                        : 'color-mix(in srgb, var(--nimi-text-primary) 55%, transparent)'
                      : `color-mix(in srgb, var(--nimi-text-primary) ${idleAlpha}%, transparent)`,
                    animation: playing
                      ? `char-voice-wave-pulse 1.1s ease-in-out ${index * -0.08}s infinite`
                      : undefined,
                  }}
                />
              );
            })}
          </span>
        ) : null}
        {durationText ? (
          <span className="shrink-0 text-[0.6875rem] font-medium leading-none tabular-nums text-[var(--nimi-text-muted)]">
            {durationText}
          </span>
        ) : null}
        <span className="sr-only">
          {copy.voicePreview}
        </span>
      </button>
    </span>
  );
}

export function useSourceVoice(locale: 'zh' | 'en', voiceSample?: SourceVoiceSample | null) {
  const copy = sourceCopy(locale);
  const voiceDurationSec = voiceSample?.durationSec != null && Number.isFinite(voiceSample.durationSec)
    ? Math.max(0, Math.round(voiceSample.durationSec)) : null;
  const voiceDurationText = voiceDurationSec != null
    ? copy.voicePreviewDuration(voiceDurationSec) : null;
  const voiceTranscript = voiceSample?.transcript?.trim() || voiceSample?.previewText?.trim() || null;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [voicePlaying, setVoicePlaying] = useState(false);
  const [voiceProgress, setVoiceProgress] = useState(0);
  const [voiceFailed, setVoiceFailed] = useState(false);

  const toggleVoice = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setVoiceFailed(false);
    if (voicePlaying) {
      audio.pause();
      return;
    }
    const playback = audio.play();
    if (playback && typeof playback.catch === 'function') {
      void playback.catch(() => {
        setVoicePlaying(false);
        setVoiceFailed(true);
      });
    }
  };

  return {
    audio: voiceSample ? (
      <audio
        key={voiceSample.previewUrl}
        ref={audioRef}
        data-testid="world-character-voice-sample-audio"
        className="hidden"
        preload="none"
        src={voiceSample.previewUrl}
        onPlay={() => { setVoicePlaying(true); setVoiceFailed(false); }}
        onPause={() => setVoicePlaying(false)}
        onEnded={() => { setVoicePlaying(false); setVoiceProgress(0); }}
        onTimeUpdate={(event) => {
          const el = event.currentTarget;
          if (el.duration && Number.isFinite(el.duration) && el.duration > 0) {
            setVoiceProgress(Math.min(1, Math.max(0, el.currentTime / el.duration)));
          }
        }}
        onError={() => { setVoicePlaying(false); setVoiceFailed(true); }}
      />
    ) : null,
    control: (compact = false) => voiceSample ? (
      <WorldCharacterVoicePill locale={locale} compact={compact} playing={voicePlaying}
        progress={voiceProgress} durationText={voiceDurationText} onToggle={toggleVoice} />
    ) : null,
    status: <>
      {voiceTranscript && voicePlaying ? (
        <p
          data-testid="world-character-voice-transcript"
          role="status"
          className="mt-2 max-w-[54ch] text-[0.8125rem] leading-6 text-[var(--nimi-text-secondary)]"
        >
          “{voiceTranscript}”
        </p>
      ) : null}

      {voiceFailed ? (
        <p role="status" className="mt-2 text-xs text-[var(--nimi-status-danger)]">
          {copy.voicePlaybackError}
        </p>
      ) : null}
    </>,
  };
}
