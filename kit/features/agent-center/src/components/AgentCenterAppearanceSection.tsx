import { AgentCenterReferenceVoiceSection } from './AgentCenterReferenceVoiceSection.js';
import { ArrowUpRight, Box, Boxes, Clapperboard, FolderOpen, Image as ImageIcon, Move3d, RotateCcw } from 'lucide-react';
import { AppearanceCover, useWorkCover } from './AppearanceCover.js';
import { NIMI_PRESENTATION_ASSET_MAX_BYTES } from '@nimiplatform/kit/core/sdk-contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  ConfirmDialog,
  InlineAlert,
  SelectField,
  TextField,
  Toggle,
  type FeedbackTone,
} from '@nimiplatform/kit/ui';
import { translateAgentCenter } from '../i18n.js';
import { matchesSpeechTarget, reviewCloudPreset, speechPresetSettings, type PresetReview } from '../cloud-preset.js';
import { appearanceFileIssue } from '../appearance-file-issue.js';
import { agentCenterEnCatalog, getAgentCenterCatalogRecord } from '../locales/index.js';
import type {
  AgentCenterI18n,
  AgentCenterPlacementActions,
  AgentCenterSession,
  AgentCenterSnapshot,
} from '../types.js';
import { SectionShell } from './AgentCenterPrimitives.js';
import { AgentCenterProductActionNotice } from './AgentCenterProductActionNotice.js';

export interface AgentCenterAppearanceSectionProps {
  readonly session: AgentCenterSession;
  readonly snapshot: AgentCenterSnapshot;
  readonly desktopDisplay?: import('react').ReactNode;
  readonly showResourcePack?: boolean;
  readonly i18n?: AgentCenterI18n;
  readonly placementActions?: AgentCenterPlacementActions;
  readonly onShowModels?: () => void;
}

type PendingKind = 'live2d' | 'glb' | 'vrm' | 'vrm-work' | 'vrma' | 'background' | { resetBackgroundAt: string } | null;
type OperationState =
  | { readonly state: 'idle'; readonly message: '' }
  | { readonly state: 'saving' | 'saved' | 'restoring' | 'restored'; readonly message: string }
  | { readonly state: 'validation-failed'; readonly message: string; readonly reasonCode: string };

const OPERATION_NOTICE_TONE: Record<OperationState['state'], FeedbackTone> = {
  idle: 'neutral',
  saving: 'info',
  saved: 'success',
  restoring: 'info',
  restored: 'success',
  'validation-failed': 'danger',
};

type AutoSaveCatalogKey = Extract<
  keyof typeof agentCenterEnCatalog,
  `AgentCenter.appearance.autoSave.${string}`
>;
type StripAutoSavePrefix<T extends string> = T extends `AgentCenter.appearance.autoSave.${infer Key}`
  ? Key
  : never;
type AutoSaveCopy = Readonly<Record<StripAutoSavePrefix<AutoSaveCatalogKey>, string>>;

const AUTOSAVE_COPY_DEFAULTS = getAgentCenterCatalogRecord(
  'AgentCenter.appearance.autoSave.',
) as AutoSaveCopy;

function message(error: unknown, resourceLimit: string): { message: string; reasonCode: string } {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (record.reasonCode === 'resource-exhausted' || record.reasonCode === 'agent-presentation-asset-too-large') {
      return { message: resourceLimit, reasonCode: record.reasonCode };
    }
    return {
      message: typeof record.message === 'string' && record.message.trim() ? record.message : String(error),
      reasonCode: typeof record.reasonCode === 'string' && record.reasonCode.trim()
        ? record.reasonCode
        : typeof record.category === 'string' && record.category.trim()
          ? record.category
          : 'appearance-save-failed',
    };
  }
  return { message: error instanceof Error ? error.message : String(error), reasonCode: 'appearance-save-failed' };
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-008
function AgentCenterResourcePackCard({
  session,
  snapshot,
  i18n,
  blocked,
  onBusyChange,
}: AgentCenterAppearanceSectionProps & {
  readonly blocked: boolean;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const appearance = snapshot.state.appearance;
  const selection = appearance.resourcePackSelection ?? null;
  const target = appearance.resourcePackTarget ?? null;
  const placementAvailability = appearance.resourcePackPlacementAvailability;
  const actionAvailable = snapshot.availability.replaceAppearance.state === 'available';
  const [pending, setPending] = useState(false);
  const [localError, setLocalError] = useState<ReturnType<typeof message> | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const activeSessionRef = useRef(session);
  activeSessionRef.current = session;
  useEffect(() => {
    setPending(false);
    setLocalError(null);
    onBusyChange(false);
    return () => {
      try {
        session.appearance.cancelResourcePackPreview?.();
      } catch {
        // Session invalidation already destroyed the review.
      }
    };
  }, [onBusyChange, session]);
  const copy = useMemo(() => ({
    active: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.active', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.active']),
    apply: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.apply', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.apply']),
    applyPending: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.applyPending', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.applyPending']),
    applyOutcomeUnknown: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.applyOutcomeUnknown', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.applyOutcomeUnknown']),
    cancel: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.cancel', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.cancel']),
    clear: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.clear', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.clear']),
    clearOutcomeUnknown: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.clearOutcomeUnknown', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.clearOutcomeUnknown']),
    description: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.description', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.description']),
    empty: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.empty', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.empty']),
    fallback: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.fallback', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.fallback']),
    preview: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.preview', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.preview']),
    renderPending: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.renderPending', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.renderPending']),
    changeInConversation: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.changeInConversation', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.changeInConversation']),
    placementNeedsConversation: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.placementNeedsConversation', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.placementNeedsConversation']),
    placementUnavailable: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.placementUnavailable', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.placementUnavailable']),
    retry: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.retry', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.retry']),
    select: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.select', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.select']),
    selected: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.selected', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.selected']),
    title: translateAgentCenter(i18n, 'AgentCenter.appearance.resourcePack.title', agentCenterEnCatalog['AgentCenter.appearance.resourcePack.title']),
  }), [i18n]);
  const mutationPending = appearance.resourcePackMutationPending
    ?? (target?.pendingTruth === 'apply-outcome-unknown'
      ? 'apply'
      : target?.pendingTruth === 'clear-outcome-unknown' ? 'clear' : null);
  const busy = blocked || pending || Boolean(mutationPending)
    || target?.phase === 'apply-in-flight' || target?.phase === 'render-pending';
  const run = async (task: () => Promise<void>) => {
    const operationSession = session;
    setPending(true);
    onBusyChange(true);
    setLocalError(null);
    try {
      await task();
    } catch (error) {
      if (activeSessionRef.current === operationSession) setLocalError(message(error, translateAgentCenter(i18n,
        'AgentCenter.appearance.autoSave.resourceLimit', AUTOSAVE_COPY_DEFAULTS.resourceLimit)));
    } finally {
      if (activeSessionRef.current === operationSession) {
        setPending(false);
        onBusyChange(false);
      }
    }
  };
  const persistentNotice = target?.mismatchReason ?? target?.error ?? null;
  const fileIssue = localError?.reasonCode === 'style'
    ? 'AgentCenter.appearance.resourcePack.unsupportedStyle'
    : localError && ['archive', 'resource', 'manifest'].includes(localError.reasonCode)
      ? 'AgentCenter.appearance.resourcePack.invalidFile'
      : null;
  const status = mutationPending === 'apply'
    ? copy.applyOutcomeUnknown
    : mutationPending === 'clear'
      ? copy.clearOutcomeUnknown
      : target?.phase === 'preview'
    ? copy.preview
    : target?.phase === 'apply-in-flight'
      ? copy.applyPending
      : target?.phase === 'render-pending'
        ? copy.renderPending
        : target?.phase === 'fallback'
          ? copy.fallback
          : target?.phase === 'selected'
            ? copy.active
            : selection ? copy.selected : copy.empty;

  return (
    <section
      aria-label={copy.title}
      className="grid min-w-0 gap-3 border-t border-[var(--nimi-border-subtle)] py-4"
    >
      <div
        className="contents"
        data-agent-center-resource-pack-card="true"
        data-agent-center-resource-pack-phase={target?.phase ?? 'default'}
        data-agent-center-resource-pack-selected={selection?.assetRef ?? ''}
      >
      <div className="grid gap-1">
        <h3 className="m-0 text-[length:var(--nimi-type-label-size)] font-semibold text-[var(--nimi-text-primary)]">{copy.title}</h3>
        <p className="m-0 text-[length:var(--nimi-type-caption-size)] leading-5 text-[var(--nimi-text-secondary)]">{copy.description}</p>
      </div>
      <div
        ref={statusRef}
        className="grid min-w-0 gap-1 text-[var(--nimi-text-secondary)]"
        role="status"
        aria-live="polite"
        tabIndex={-1}
      >
        <span className="text-[length:var(--nimi-type-body-sm-size)]">{status}</span>
        {selection ? (
          <span className="truncate font-mono text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]" title={selection.assetRef}>
            {selection.assetRef}
          </span>
        ) : null}
        {target?.reviewFileName ? (
          <span className="truncate text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]">{target.reviewFileName}</span>
        ) : null}
        <span data-agent-center-resource-pack-pending-truth={target?.pendingTruth ?? ''} />
      </div>
      <div className="flex flex-wrap gap-2">
        {session.appearance.selectResourcePack ? (
          <Button
            data-agent-center-resource-pack-action="select"
            disabled={!actionAvailable || busy}
            leadingIcon={<FolderOpen aria-hidden="true" className="h-4 w-4" />}
            onClick={() => { void run(() => session.appearance.selectResourcePack!()); }}
            size="sm"
            tone="secondary"
          >
            {copy.select}
          </Button>
        ) : (
          <Button
            data-agent-center-resource-pack-action="place"
            trailingIcon={<ArrowUpRight aria-hidden="true" className="h-4 w-4" />}
            disabled={!actionAvailable || busy
              || placementAvailability?.state !== 'available'
              || !session.appearance.openResourcePackInConversation}
            onClick={() => {
              if (session.appearance.openResourcePackInConversation) {
                void run(() => session.appearance.openResourcePackInConversation!());
              }
            }}
            size="sm"
            tone="secondary"
          >
            {copy.changeInConversation}
          </Button>
        )}
        {target?.phase === 'preview' && session.appearance.applyResourcePack ? (
          <Button
            data-agent-center-resource-pack-action="apply"
            disabled={!actionAvailable || busy}
            onClick={() => {
              void run(async () => {
                await session.appearance.applyResourcePack!();
                statusRef.current?.focus();
              });
            }}
            size="sm"
            tone="primary"
          >
            {copy.apply}
          </Button>
        ) : null}
        {target?.phase === 'preview' && session.appearance.cancelResourcePackPreview ? (
          <Button
            data-agent-center-resource-pack-action="cancel"
            disabled={busy}
            onClick={() => {
              session.appearance.cancelResourcePackPreview?.();
              statusRef.current?.focus();
            }}
            size="sm"
            tone="secondary"
          >
            {copy.cancel}
          </Button>
        ) : null}
        {selection ? (
          <Button
            data-agent-center-resource-pack-action="clear"
            disabled={!actionAvailable || busy}
            onClick={() => {
              void run(async () => {
                await session.appearance.clearResourcePack();
                statusRef.current?.focus();
              });
            }}
            size="sm"
            tone="secondary"
          >
            {copy.clear}
          </Button>
        ) : null}
        {selection && target?.phase === 'fallback' && session.appearance.retryResourcePack ? (
          <Button
            data-agent-center-resource-pack-action="retry"
            disabled={!actionAvailable || busy}
            onClick={() => { void run(() => session.appearance.retryResourcePack!()); }}
            size="sm"
            tone="secondary"
          >
            {copy.retry}
          </Button>
        ) : null}
      </div>
      {!session.appearance.selectResourcePack && placementAvailability?.state === 'unavailable' ? (
        <span
          className="text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]"
          data-agent-center-resource-pack-placement-unavailable={placementAvailability.reasonCode}
        >
          {placementAvailability.reasonCode === 'selection-required'
            ? copy.placementNeedsConversation
            : copy.placementUnavailable}
        </span>
      ) : null}
      {persistentNotice ? <InlineAlert tone="warning">{persistentNotice}</InlineAlert> : null}
      {localError && localError.message !== persistentNotice ? (
        <InlineAlert tone="warning">
          {fileIssue
            ? translateAgentCenter(i18n, fileIssue, agentCenterEnCatalog[fileIssue])
            : translateAgentCenter(i18n, 'AgentCenter.error.actionFailed', agentCenterEnCatalog['AgentCenter.error.actionFailed'])}
          <details className="mt-1 break-words text-xs">
            <summary className="cursor-pointer">{translateAgentCenter(i18n, 'AgentCenter.error.details', agentCenterEnCatalog['AgentCenter.error.details'])}</summary>
            {localError.message}
          </details>
        </InlineAlert>
      ) : null}
      </div>
    </section>
  );
}

// @nimi-authority: rule.nimi.platform.ui-design-system.p-agent-center-008
export function AgentCenterAppearanceSection({ session, snapshot, i18n, placementActions, showResourcePack = false, desktopDisplay, onShowModels }: AgentCenterAppearanceSectionProps) {
  const appearance = snapshot.state.appearance;
  const invalid = appearance.avatarAssetValid === false || appearance.status === 'invalid';
  const cover = useWorkCover(session, invalid ? null : appearance.avatarAssetRef, appearance.motionAssetRef);
  const t = (key: keyof typeof agentCenterEnCatalog) => translateAgentCenter(i18n, key, agentCenterEnCatalog[key]);
  const availability = snapshot.availability.replaceAppearance;
  const [showFormats, setShowFormats] = useState(false);
  const [pendingKind, setPendingKind] = useState<PendingKind>(null);
  const [resourcePackCardBusy, setResourcePackCardBusy] = useState(false);
  const [operation, setOperation] = useState<OperationState>({ state: 'idle', message: '' });
  const [review, setReview] = useState<(PresetReview & { session: AgentCenterSession }) | null>(null);
  const [customPresetVoiceInput, setCustomPresetVoiceInput] = useState('');
  const [customPresetVoiceError, setCustomPresetVoiceError] = useState('');
  const appearanceOperationRef = useRef<object | null>(null);
  const activeSessionRef = useRef(session);
  activeSessionRef.current = session;
  useEffect(() => {
    appearanceOperationRef.current = null;
    setShowFormats(false);
    setPendingKind(null);
    setReview(null);
    setResourcePackCardBusy(false);
    setOperation({ state: 'idle', message: '' });
    setCustomPresetVoiceInput('');
    setCustomPresetVoiceError('');
  }, [session]);
  const copy = useMemo(() => Object.fromEntries(
    Object.entries(AUTOSAVE_COPY_DEFAULTS).map(([key, fallback]) => [
      key,
      translateAgentCenter(i18n, `AgentCenter.appearance.autoSave.${key}`, fallback),
    ]),
  ) as AutoSaveCopy, [i18n]);
  const voiceCopy = useMemo(() => ({
    defaultVoiceTitle: translateAgentCenter(i18n, 'AgentCenter.appearance.defaultVoiceTitle', agentCenterEnCatalog['AgentCenter.appearance.defaultVoiceTitle']),

    defaultVoiceUnset: translateAgentCenter(i18n, 'AgentCenter.appearance.defaultVoiceUnset', agentCenterEnCatalog['AgentCenter.appearance.defaultVoiceUnset']),
    avatarAutoplayLabel: translateAgentCenter(i18n, 'AgentCenter.appearance.avatarAutoplayLabel', agentCenterEnCatalog['AgentCenter.appearance.avatarAutoplayLabel']),
    avatarAutoplayDescription: translateAgentCenter(
      i18n,
      'AgentCenter.appearance.avatarAutoplayDescription',
      agentCenterEnCatalog['AgentCenter.appearance.avatarAutoplayDescription'],
    ),
    catalogLabel: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceCatalogLabel', agentCenterEnCatalog['AgentCenter.appearance.voiceCatalogLabel']),

    catalogUnavailable: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceCatalogUnavailable', agentCenterEnCatalog['AgentCenter.appearance.voiceCatalogUnavailable']),
    catalogEmpty: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceCatalogEmpty', agentCenterEnCatalog['AgentCenter.appearance.voiceCatalogEmpty']),
    catalogTruncated: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceCatalogTruncated', agentCenterEnCatalog['AgentCenter.appearance.voiceCatalogTruncated']),
    currentVoiceMissing: translateAgentCenter(i18n, 'AgentCenter.appearance.currentVoiceMissing', agentCenterEnCatalog['AgentCenter.appearance.currentVoiceMissing']),
    savedVoice: translateAgentCenter(i18n, 'AgentCenter.appearance.savedVoice', agentCenterEnCatalog['AgentCenter.appearance.savedVoice']),
    retryLabel: translateAgentCenter(i18n, 'AgentCenter.appearance.retryLabel', agentCenterEnCatalog['AgentCenter.appearance.retryLabel']),
    revisionLabel: (revision: string) => translateAgentCenter(
      i18n,
      'AgentCenter.appearance.revisionLabel',
      agentCenterEnCatalog['AgentCenter.appearance.revisionLabel'],
      { revision },
    ),
    voiceKindPreset: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceKindPreset', agentCenterEnCatalog['AgentCenter.appearance.voiceKindPreset']),
    voiceKindAsset: translateAgentCenter(i18n, 'AgentCenter.appearance.voiceKindAsset', agentCenterEnCatalog['AgentCenter.appearance.voiceKindAsset']),
    customPresetVoiceLabel: translateAgentCenter(i18n, 'AgentCenter.appearance.customPresetVoiceLabel', agentCenterEnCatalog['AgentCenter.appearance.customPresetVoiceLabel']),
    customPresetVoicePlaceholder: translateAgentCenter(i18n, 'AgentCenter.appearance.customPresetVoicePlaceholder', agentCenterEnCatalog['AgentCenter.appearance.customPresetVoicePlaceholder']),
    customPresetVoiceApply: translateAgentCenter(i18n, 'AgentCenter.appearance.customPresetVoiceApply', agentCenterEnCatalog['AgentCenter.appearance.customPresetVoiceApply']),
    customPresetVoiceHint: translateAgentCenter(i18n, 'AgentCenter.appearance.customPresetVoiceHint', agentCenterEnCatalog['AgentCenter.appearance.customPresetVoiceHint']),
    customPresetVoiceInvalid: translateAgentCenter(i18n, 'AgentCenter.appearance.customPresetVoiceInvalid', agentCenterEnCatalog['AgentCenter.appearance.customPresetVoiceInvalid']),
  }), [i18n]);
  const actionAvailable = availability.state === 'available';
  const appearanceOperationBusy = operation.state === 'saving' || operation.state === 'restoring'
    || appearance.referenceVoice?.phase === 'creating' || appearance.referenceVoice?.phase === 'binding';
  const resourcePackMutationBusy = resourcePackCardBusy
    || appearance.resourcePackTarget?.phase === 'apply-in-flight'
    || appearance.resourcePackTarget?.phase === 'render-pending'
    || appearance.resourcePackMutationPending === 'apply'
    || appearance.resourcePackMutationPending === 'clear';
  const appearanceWritesBlocked = appearanceOperationBusy || resourcePackMutationBusy;
  const canReplace = actionAvailable && !appearanceWritesBlocked && Boolean(session.appearance.replaceAvatar);
  const canImportBackground = actionAvailable && !appearanceWritesBlocked && Boolean(session.appearance.importBackground);
  const backgroundRevision = appearance.backgroundRef && appearance.presentationRevision;
  const resetPending = pendingKind !== null && typeof pendingKind === 'object';
  const addingFile = typeof pendingKind === 'string' && pendingKind !== 'background'
    && (pendingKind === 'vrma' ? !appearance.motionAssetRef : !appearance.avatarAssetRef);
  const canRestore = snapshot.availability.restorePreviousAppearance.state === 'available'
    && Boolean(appearance.previousSelection);
  const hasDefaultVoice = Boolean(appearance.defaultVoiceReference?.trim());
  const voiceCatalog = appearance.voiceCatalog;
  const needsSpeechModel = snapshot.reads.sharedAIConfig === 'loaded'
    && snapshot.state.capabilities.some(item => item.capability === 'audio.synthesize' && item.configurationState === 'not_configured');
  const showSpeechModels = placementActions?.openReferenceVoiceSetup
    ? () => placementActions.openReferenceVoiceSetup?.('synthesis')
    : needsSpeechModel ? onShowModels : undefined;
  const voiceOptions = voiceCatalog?.state === 'ready' ? voiceCatalog.options : [];
  const { cloud, target, unknown, locked, mismatch } = speechPresetSettings(snapshot);
  const preset = appearance.defaultVoiceReference?.startsWith('preset_voice_id:');
  const presetText = (key: keyof typeof agentCenterEnCatalog, values: Record<string, string>) =>
    translateAgentCenter(i18n, key, agentCenterEnCatalog[key], values);
  const selectedVoiceMissing = hasDefaultVoice
    && !voiceOptions.some((voice) => voice.reference === appearance.defaultVoiceReference);
  const canWriteDefaultVoice = actionAvailable
    && !appearanceWritesBlocked
    && Boolean(session.appearance.setDefaultVoice);
  const canSetDefaultVoice = canWriteDefaultVoice
    && voiceOptions.length > 0;
  const canToggleAutoplay = actionAvailable
    && !appearanceWritesBlocked
    && Boolean(session.appearance.setAvatarAutoplay)
    && (appearance.avatarAutoplay || (hasDefaultVoice && !mismatch && !unknown));

  const beginAppearanceOperation = () => {
    if (appearanceWritesBlocked || appearanceOperationRef.current) return null;
    const token = {};
    appearanceOperationRef.current = token;
    return token;
  };
  const choose = (kind: 'live2d' | 'glb' | 'vrm' | 'vrm-work' | 'vrma') => {
    if (canReplace && !appearanceOperationRef.current) setPendingKind(kind);
  };
  const replace = async () => {
    const operationSession = session;
    const kind = pendingKind;
    setPendingKind(null);
    if (!kind || !actionAvailable) return;
    if (typeof kind === 'string' && !(kind === 'background' ? canImportBackground : canReplace)) return;
    const token = beginAppearanceOperation();
    if (!token) return;
    setOperation({ state: 'saving', message: typeof kind === 'string' ? copy.importing : copy.saving });
    try {
      if (typeof kind === 'object') {
        await session.replaceAppearance({
          expectedRevision: kind.resetBackgroundAt,
          intent: { backgroundAssetReference: null },
          importedAssets: [],
        });
      } else if (kind === 'background') {
        await session.appearance.importBackground!();
      } else {
        await session.appearance.replaceAvatar!(kind);
        if (activeSessionRef.current === operationSession) setShowFormats(false);
      }
      if (activeSessionRef.current !== operationSession) return;
      setOperation({ state: 'saved', message: copy.saved });
    } catch (error) {
      if (activeSessionRef.current !== operationSession) return;
      const failure = message(error, copy.resourceLimit);
      if (failure.reasonCode === 'selection-canceled') {
        setOperation({ state: 'idle', message: '' });
        return;
      }
      const issue = appearanceFileIssue(failure.reasonCode);
      const detail = typeof kind === 'string' && kind !== 'background' && issue === 'resourceLimit'
        ? translateAgentCenter(i18n, 'AgentCenter.appearance.avatarSizeLimit', agentCenterEnCatalog['AgentCenter.appearance.avatarSizeLimit'],
          { limitMiB: NIMI_PRESENTATION_ASSET_MAX_BYTES[kind === 'vrma' ? 'motion' : 'avatar'] / (1024 * 1024) })
        : issue ? copy[issue] : failure.message;
      setOperation({
        state: 'validation-failed',
        reasonCode: failure.reasonCode,
        message: issue ? `${copy.validationFailed} ${detail}`
          : failure.reasonCode === 'resource-exhausted' ? copy.resourceLimit : copy.saveUnconfirmed,
      });
    } finally {
      if (appearanceOperationRef.current === token) appearanceOperationRef.current = null;
    }
  };
  const restore = async () => {
    if (!canRestore) return;
    const token = beginAppearanceOperation();
    if (!token) return;
    const operationSession = session;
    setOperation({ state: 'restoring', message: copy.restoring });
    try {
      await session.restorePreviousAppearance();
      if (activeSessionRef.current !== operationSession) return;
      setOperation({ state: 'restored', message: copy.restored });
    } catch (error) {
      if (activeSessionRef.current !== operationSession) return;
      const failure = message(error, copy.resourceLimit);
      setOperation({
        state: 'validation-failed',
        reasonCode: failure.reasonCode,
        message: failure.reasonCode === 'resource-exhausted' ? copy.resourceLimit : copy.saveUnconfirmed,
      });
    } finally {
      if (appearanceOperationRef.current === token) appearanceOperationRef.current = null;
    }
  };
  const toggleAutoplay = async (next: boolean) => {
    if (!canToggleAutoplay || !session.appearance.setAvatarAutoplay) return;
    const token = beginAppearanceOperation();
    if (!token) return;
    const operationSession = session;
    setOperation({ state: 'saving', message: copy.saving });
    try {
      await session.appearance.setAvatarAutoplay(next);
      if (activeSessionRef.current !== operationSession) return;
      setOperation({ state: 'saved', message: copy.saved });
    } catch (error) {
      if (activeSessionRef.current !== operationSession) return;
      const failure = message(error, copy.resourceLimit);
      setOperation({
        state: 'validation-failed',
        reasonCode: failure.reasonCode,
        message: failure.reasonCode === 'resource-exhausted' ? copy.resourceLimit : copy.saveUnconfirmed,
      });
    } finally {
      if (appearanceOperationRef.current === token) appearanceOperationRef.current = null;
    }
  };
  const setDefaultVoice = async (reference: string, approved?: PresetReview) => {
    if (!actionAvailable || !session.appearance.setDefaultVoice) return false;
    if (reference.startsWith('preset_voice_id:') && !approved && (cloud || unknown)) {
      const selected = reviewCloudPreset(snapshot, reference);
      if (selected) setReview({ ...selected, session });
      else setOperation({ state: 'validation-failed', reasonCode: 'preset-unavailable', message: t('AgentCenter.appearance.presetUnknown') });
      return false;
    }
    const token = beginAppearanceOperation();
    if (!token) return false;
    const operationSession = session;
    setOperation({ state: 'saving', message: copy.saving });
    try {
      if (approved) {
        const current = reviewCloudPreset(session.getSnapshot(), reference);
        if (!current || current.sharedRevision !== approved.sharedRevision ||
          current.presentationRevision !== approved.presentationRevision || !matchesSpeechTarget(current.target, approved.target)) {
          setOperation({ state: 'validation-failed', reasonCode: 'preset-changed', message: t('AgentCenter.appearance.presetChanged') });
          return false;
        }
        await session.replaceAppearance({
          expectedRevision: approved.presentationRevision,
          intent: { defaultVoiceReference: reference, expectedPresetConfigRevision: approved.sharedRevision },
          importedAssets: [],
        });
        const result = session.getSnapshot().state.appearance;
        if (result.defaultVoiceReference !== reference || !matchesSpeechTarget(result.presetVoiceTarget, approved.target)) {
          throw new Error('Unconfirmed cloud preset');
        }
        setCustomPresetVoiceInput('');
      } else {
        await session.appearance.setDefaultVoice(reference);
      }
      if (activeSessionRef.current !== operationSession) return false;
      setOperation({ state: 'saved', message: copy.saved });
      return true;
    } catch (error) {
      if (activeSessionRef.current !== operationSession) return false;
      const failure = message(error, copy.resourceLimit);
      setOperation({
        state: 'validation-failed',
        reasonCode: failure.reasonCode,
        message: failure.reasonCode === 'resource-exhausted' ? copy.resourceLimit : copy.saveUnconfirmed,
      });
      return false;
    } finally {
      if (appearanceOperationRef.current === token) appearanceOperationRef.current = null;
    }
  };
  const applyCustomPresetVoice = async () => {
    if (!canWriteDefaultVoice) return;
    const raw = customPresetVoiceInput.trim();
    if (!raw) return;
    // Never accept voice_asset_id: or provider_voice_ref: through custom preset entry;
    // voice_asset_id: bindings remain strictly owned via the catalog / creation flow.
    if (raw.startsWith('voice_asset_id:') || raw.startsWith('provider_voice_ref:')) {
      setCustomPresetVoiceError(voiceCopy.customPresetVoiceInvalid);
      return;
    }
    const presetId = raw.startsWith('preset_voice_id:')
      ? raw.slice('preset_voice_id:'.length).trim()
      : raw;
    const canonicalRef = `preset_voice_id:${presetId}`;
    if (
      !presetId
      || /[\u0000-\u001f\u007f]/u.test(presetId)
      || new TextEncoder().encode(canonicalRef).byteLength > 256
    ) {
      setCustomPresetVoiceError(voiceCopy.customPresetVoiceInvalid);
      return;
    }
    setCustomPresetVoiceError('');
    const saved = await setDefaultVoice(canonicalRef);
    if (saved) {
      setCustomPresetVoiceInput('');
    }
  };
  return (
    <SectionShell labelledBy="agent-center-appearance-title">
      <h2 id="agent-center-appearance-title" className="sr-only">{copy.title}</h2>
      {!actionAvailable ? (
        <AgentCenterProductActionNotice
          action="replaceAppearance"
          availability={availability}
          i18n={i18n}
          onOpenRuntimeSettings={placementActions?.openRuntimeSettings}
          session={session}
        />
      ) : null}
      <div className="min-w-0" data-agent-center-appearance-surface="saved-work">
        <div className="flex flex-wrap items-stretch gap-x-6 gap-y-3 pb-4">
          {cover?.url && <AppearanceCover key={cover.url} url={cover.url} label={t('AgentCenter.appearance.cover')} hint={copy.viewWork} close={copy.cancel} />}
          <div className="min-w-0 flex-[3_1_28rem]">
            <section aria-labelledby="agent-center-avatar-title" className="grid gap-2 pb-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="grid min-w-0 gap-1">
                  <h3 id="agent-center-avatar-title" className="m-0 break-words text-[length:var(--nimi-type-label-size)] font-semibold text-[var(--nimi-text-primary)]">
                    {cover?.name || copy.current}
                  </h3>
                  <p className="m-0 text-[length:var(--nimi-type-caption-size)] leading-5 text-[var(--nimi-text-secondary)]">
                    {appearance.avatarAssetRef
                      ? <>{appearance.contentFormat?.toUpperCase()}{appearance.motionAssetRef ? ' + VRMA' : ''} · {invalid ? copy.invalidWork : cover?.url ? t('AgentCenter.appearance.cover') : copy.viewWork}</>
                      : copy.empty}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {canRestore ? (
                    <Button disabled={appearanceWritesBlocked} leadingIcon={<RotateCcw aria-hidden="true" className="h-4 w-4" />} onClick={() => void restore()} size="sm" tone="ghost">
                      {copy.restore}
                    </Button>
                  ) : null}
                  <Button size="sm" tone="secondary" aria-expanded={showFormats} aria-controls="appearance-file-options"
                    disabled={!canReplace} leadingIcon={<FolderOpen aria-hidden="true" className="h-4 w-4" />} onClick={() => setShowFormats(!showFormats)}>
                    {appearance.avatarAssetRef ? copy.changeFile : copy.addFile}
                  </Button>
                </div>
              </div>
              {appearance.contentFormat === 'vrm' && appearance.avatarAssetRef && (
                <div className="flex flex-wrap items-center gap-2 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
                  {cover?.motionName && <span className="break-all">{cover.motionName}</span>}
                  <Button disabled={!canReplace} leadingIcon={<Move3d aria-hidden="true" size={15} />} onClick={() => choose('vrma')} size="sm" tone="ghost">
                    {appearance.motionAssetRef ? copy.replaceMotion : copy.addMotion}
                  </Button>
                </div>
              )}
              <div id="appearance-file-options" hidden={!showFormats}>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={!canReplace} leadingIcon={<Boxes aria-hidden="true" size={15} />} onClick={() => choose('vrm-work')} size="sm" tone="secondary">
                    {copy.importWork}
                  </Button>
                  <Button disabled={!canReplace} leadingIcon={<Box aria-hidden="true" size={15} />} onClick={() => choose('vrm')} size="sm" tone="secondary">
                    {copy.replaceVrm}
                  </Button>
                  <Button disabled={!canReplace} leadingIcon={<Clapperboard aria-hidden="true" size={15} />} onClick={() => choose('glb')} size="sm" tone="secondary">
                    {copy.importGlb}
                  </Button>
                  <Button disabled={!canReplace} leadingIcon={<FolderOpen aria-hidden="true" size={15} />} onClick={() => choose('live2d')} size="sm" tone="secondary">
                    {copy.replaceLive2d}
                  </Button>
                </div>
              </div>
              {appearance.avatarAssetRef ? (
                <details className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
                  <summary className="cursor-pointer">{t('AgentCenter.appearance.fileDetails')}</summary>
                  <p className="my-2 break-all font-mono">{appearance.avatarAssetRef}</p>
                  {appearance.motionAssetRef ? <p className="my-2 break-all font-mono">{appearance.motionAssetRef}</p> : null}
                  <span>{voiceCopy.revisionLabel(appearance.workRevision || '—')}</span>
                </details>
              ) : null}
            </section>
            {desktopDisplay}
          </div>
        </div>

        <section aria-labelledby="agent-center-background-title" className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--nimi-border-subtle)] py-4">
          <div>
            <h3 id="agent-center-background-title" className="m-0 text-[length:var(--nimi-type-label-size)] font-semibold text-[var(--nimi-text-primary)]">{t('AgentCenter.appearance.backgroundTitle')}</h3>
            <p className="m-0 mt-1 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">{appearance.backgroundRef ? t('AgentCenter.appearance.backgroundCustom') : t('AgentCenter.appearance.backgroundDefault')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {backgroundRevision ? (
              <Button disabled={!actionAvailable || appearanceWritesBlocked} onClick={() => setPendingKind({ resetBackgroundAt: backgroundRevision })} size="sm" tone="ghost">
                {t('AgentCenter.appearance.backgroundResetLabel')}
              </Button>
            ) : null}
            <Button data-agent-center-background-import="true" disabled={!canImportBackground} leadingIcon={<ImageIcon aria-hidden="true" className="h-4 w-4" />} onClick={() => setPendingKind('background')} size="sm" tone="secondary">
              {t('AgentCenter.appearance.backgroundImportLabel')}
            </Button>
          </div>
        </section>

        <section aria-labelledby="agent-center-voice-title" className="grid min-w-0 gap-3 border-t border-[var(--nimi-border-subtle)] py-4">
          <div className="grid min-w-0 gap-3" data-agent-center-default-voice={hasDefaultVoice ? 'bound' : 'unset'}>
            <div className="flex items-center justify-between gap-3">
              <h3 id="agent-center-voice-title" className="m-0 text-[length:var(--nimi-type-label-size)] font-semibold text-[var(--nimi-text-primary)]">{voiceCopy.defaultVoiceTitle}</h3>
              {hasDefaultVoice ? <Button disabled={!actionAvailable || appearanceWritesBlocked || !session.appearance.setDefaultVoice} onClick={() => void setDefaultVoice('')} size="sm" tone="ghost">{t('AgentCenter.appearance.clearDefaultVoice')}</Button> : null}
            </div>
            {unknown && (locked || preset) ? <InlineAlert tone="warning">{t('AgentCenter.appearance.presetUnknown')}</InlineAlert>
              : locked ? <div className="grid gap-2 break-words" data-agent-center-preset={mismatch ? 'changed' : 'fixed'}>
                <InlineAlert tone={mismatch ? 'warning' : 'success'}>
                  {presetText(mismatch ? 'AgentCenter.appearance.presetMismatch' : 'AgentCenter.appearance.presetLocked',
                    { provider: locked.provider, model: locked.modelId })}
                </InlineAlert>
                {mismatch && onShowModels ? <Button size="sm" tone="secondary" onClick={onShowModels}>{t('AgentCenter.appearance.presetViewModels')}</Button> : null}
              </div> : null}
            {cloud && target && !unknown && (!locked || mismatch) ? <div className="grid min-w-0 gap-2 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]">
              <span className="break-words">{presetText('AgentCenter.appearance.presetModel', { provider: target.provider, model: target.modelId })}</span>
              {preset && !locked ? <>
                <span>{t('AgentCenter.appearance.presetUnbound')}</span>
                <Button size="sm" tone="secondary" disabled={!canWriteDefaultVoice}
                  onClick={() => void setDefaultVoice(appearance.defaultVoiceReference!)}>{t('AgentCenter.appearance.presetBind')}</Button>
              </> : null}
            </div> : null}
            {voiceOptions.length > 0 || hasDefaultVoice ? (
              <div className="min-w-0" data-agent-center-default-voice-reference={appearance.defaultVoiceReference || ''}>
                <SelectField
                  aria-label={voiceCopy.catalogLabel}
                  disabled={!canSetDefaultVoice}
                  onValueChange={(reference) => void setDefaultVoice(reference)}
                  options={[...(selectedVoiceMissing ? [{ value: appearance.defaultVoiceReference!, label: `${voiceCopy.savedVoice}: ${appearance.defaultVoiceReference}`, disabled: true }] : []), ...voiceOptions.map((voice) => ({ value: voice.reference, label: `${voice.name} · ${voice.kind === 'preset_voice_id' ? voiceCopy.voiceKindPreset : voiceCopy.voiceKindAsset}` }))]}
                  placeholder={mismatch ? t('AgentCenter.appearance.presetChooseAgain') : voiceCopy.defaultVoiceUnset}
                  value={mismatch ? '' : appearance.defaultVoiceReference || ''}
                />
              </div>
            ) : null}
            {cloud && !unknown ? <p className="m-0 text-[length:var(--nimi-type-caption-size)] leading-[1.5] text-[var(--nimi-text-secondary)]">{t('AgentCenter.appearance.presetCost')}</p> : null}
            {!mismatch && selectedVoiceMissing && voiceCatalog?.state === 'ready' && !voiceCatalog.truncated ? <InlineAlert tone="warning">{voiceCopy.currentVoiceMissing}</InlineAlert> : null}
            {voiceCatalog?.state === 'ready' && voiceOptions.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-secondary)]">{needsSpeechModel ? t('AgentCenter.appearance.speechNotConfigured') : voiceCopy.catalogEmpty}</span>
                {showSpeechModels ? <Button onClick={showSpeechModels} size="sm" tone="secondary">{t('AgentCenter.appearance.configureSpeech')}</Button> : null}
              </div>
            ) : null}
            {voiceCatalog?.state === 'ready' && voiceCatalog.truncated ? <InlineAlert tone="warning">{voiceCopy.catalogTruncated}</InlineAlert> : null}
            {!voiceCatalog || voiceCatalog.state === 'unavailable' ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-status-warning-soft-text)]">{voiceCopy.catalogUnavailable}</span>
                <Button onClick={() => void session.refresh()} size="sm" tone="secondary">{voiceCopy.retryLabel}</Button>
              </div>
            ) : null}
            {session.appearance.setDefaultVoice ? (
              <details className="min-w-0 text-[length:var(--nimi-type-caption-size)] text-[var(--nimi-text-secondary)]" data-agent-center-custom-preset-voice="true">
                <summary className="cursor-pointer">{voiceCopy.customPresetVoiceLabel}</summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <TextField
                      id="agent-center-custom-preset-voice-input"
                      data-agent-center-custom-preset-voice-input="true"
                      aria-label={voiceCopy.customPresetVoiceLabel}
                      disabled={!canWriteDefaultVoice}
                      placeholder={voiceCopy.customPresetVoicePlaceholder}
                      value={customPresetVoiceInput}
                      onChange={(event) => {
                        setCustomPresetVoiceInput(event.currentTarget.value);
                        if (customPresetVoiceError) setCustomPresetVoiceError('');
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void applyCustomPresetVoice();
                        }
                      }}
                    />
                  </div>
                  <Button
                    data-agent-center-custom-preset-voice-apply="true"
                    disabled={!canWriteDefaultVoice || !customPresetVoiceInput.trim()}
                    onClick={() => void applyCustomPresetVoice()}
                    size="sm"
                    tone="secondary"
                  >
                    {voiceCopy.customPresetVoiceApply}
                  </Button>
                </div>
                {customPresetVoiceError ? (
                  <InlineAlert tone="warning">{customPresetVoiceError}</InlineAlert>
                ) : (
                  <p className="m-0 text-[length:var(--nimi-type-overline-size)] text-[var(--nimi-text-muted)]">
                    {voiceCopy.customPresetVoiceHint}
                  </p>
                )}
              </details>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <span className="text-[length:var(--nimi-type-body-sm-size)] text-[var(--nimi-text-primary)]">{voiceCopy.avatarAutoplayLabel}</span>
              <p id="agent-center-autoplay-help" className="m-0 mt-1 text-[length:var(--nimi-type-caption-size)] leading-5 text-[var(--nimi-text-secondary)]">
                {!hasDefaultVoice && !appearance.avatarAutoplay ? t('AgentCenter.appearance.autoplayNeedsVoice') : voiceCopy.avatarAutoplayDescription}
              </p>
            </div>
            <span className="inline-flex shrink-0" data-agent-center-avatar-autoplay={appearance.avatarAutoplay ? 'enabled' : 'disabled'}>
              <Toggle ariaLabel={voiceCopy.avatarAutoplayLabel} checked={appearance.avatarAutoplay === true} disabled={!canToggleAutoplay} onValueChange={(next) => void toggleAutoplay(next)} />
            </span>
          </div>
          <AgentCenterReferenceVoiceSection session={session} snapshot={snapshot} i18n={i18n} placementActions={placementActions} blocked={appearanceWritesBlocked} />
        </section>

        {showResourcePack ? (
          <AgentCenterResourcePackCard blocked={appearanceOperationBusy} i18n={i18n} onBusyChange={setResourcePackCardBusy} session={session} snapshot={snapshot} />
        ) : null}
        {operation.message ? (
          <div className="sticky bottom-0 bg-[var(--nimi-surface-card)] py-2" role="status" aria-live="polite">
            <InlineAlert tone={OPERATION_NOTICE_TONE[operation.state]}>
              <span data-agent-center-appearance-operation={operation.state}>{operation.message}</span>
              {operation.state === 'validation-failed' ? <span data-agent-center-validation-reason={operation.reasonCode} /> : null}
            </InlineAlert>
          </div>
        ) : null}
      </div>

      {review && review.session === session ? (
        <ConfirmDialog
          open
          title={presetText('AgentCenter.appearance.presetTitle', { name: review.name })}
          message={presetText('AgentCenter.appearance.presetBody', {
            id: review.reference.slice('preset_voice_id:'.length), provider: review.target.provider,
            model: review.target.modelId, dialect: review.target.wireDialect,
          })}
          confirmLabel={t('AgentCenter.appearance.presetConfirm')}
          cancelLabel={copy.cancel}
          confirmTone="primary"
          onClose={() => setReview(null)}
          onConfirm={() => { setReview(null); void setDefaultVoice(review.reference, review); }}
        />
      ) : null}

      <ConfirmDialog
        cancelLabel={copy.cancel}
        confirmLabel={resetPending ? t('AgentCenter.appearance.backgroundResetConfirm') : addingFile ? copy.selectFile : copy.confirm}
        confirmTone="primary"
        loading={appearanceOperationBusy}
        message={resetPending ? t('AgentCenter.appearance.backgroundResetWarning')
          : pendingKind === 'background' ? t('AgentCenter.appearance.backgroundImportWarning')
          : pendingKind === 'glb' ? (addingFile ? copy.addGlbWarning : copy.glbWarning)
          : pendingKind === 'vrm-work' ? (addingFile ? copy.addWorkWarning : copy.workWarning)
          : pendingKind === 'vrma' ? (addingFile ? copy.addMotionWarning : copy.motionWarning)
          : addingFile ? copy.addWarning : copy.warning}
        onClose={() => setPendingKind(null)}
        onConfirm={() => { void replace(); }}
        open={pendingKind !== null}
        title={resetPending ? t('AgentCenter.appearance.backgroundResetTitle')
          : pendingKind === 'background' ? t('AgentCenter.appearance.backgroundImportTitle')
          : pendingKind === 'vrma' ? (appearance.motionAssetRef ? copy.replaceMotion : copy.addMotion)
          : appearance.avatarAssetRef ? copy.warningTitle : copy.addFile}
      />
    </SectionShell>
  );
}
