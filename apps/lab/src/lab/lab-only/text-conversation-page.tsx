import { useEffect, useState } from 'react';
import {
  Button,
  ConfirmDialog,
  InlineAlert,
  StatusBadge,
  TextareaField,
} from '@nimiplatform/kit/ui';
import { createNimiClientId } from '@nimiplatform/sdk';
import type { NimiRuntimeAIReasoningOptions } from '@nimiplatform/sdk/ai';
import { LabReasoningControls } from './reasoning-controls.js';

import type { StudioRuntimeInspection } from '../../ai-studio-core/runtime-types.js';
import { useStudioRunTargetSummary } from '../../ai-studio-core/section-ai-testing-run.js';
import { useLabRendererHost, useLabWebView } from '../../renderer/context.js';
import { useTranslation } from '../../shell/i18n/index.js';
import { openLabModelSettings } from '../lab-ai-slots.js';
import { LabAIStudioAdapter } from '../lab-ai-studio-adapter.js';
import { labTextConversationCapability } from './capability-test-registrations.js';
import { LabConversationExport, LabConversationTranscript, type LabConversationDisplayMessage } from './conversation-transcript.js';
import {
  INITIAL_LAB_TEXT_CONVERSATION_STATE,
  LAB_TEXT_CONVERSATION_MAX_BYTES,
  createLabTextConversationController,
  labTextConversationContinuity,
  type LabTextConversationController,
  type LabTextConversationNotice,
  type LabTextConversationState,
} from './text-conversation.js';

export function LabTextConversationPage(props: { readonly runtime: StudioRuntimeInspection | null }) {
  return (
    <LabAIStudioAdapter>
      <LabTextConversationSurface {...props} />
    </LabAIStudioAdapter>
  );
}

const kib = (bytes: number) => Math.ceil(bytes / 1024);

function LabTextConversationSurface({ runtime }: { readonly runtime: StudioRuntimeInspection | null }) {
  const rendererHost = useLabRendererHost();
  const { connected: transportConnected } = useLabWebView();
  const { t } = useTranslation();
  const registration = labTextConversationCapability;
  const runTarget = useStudioRunTargetSummary(registration, runtime);
  const client = rendererHost.sdk.localAppClient;
  const clock = rendererHost.clock;
  const [session, setSession] = useState<LabTextConversationController | null>(null);
  const [state, setState] = useState<LabTextConversationState>(INITIAL_LAB_TEXT_CONVERSATION_STATE);
  const [draft, setDraft] = useState('');
  const [reasoning, setReasoning] = useState<NimiRuntimeAIReasoningOptions>();
  const [reasoningValid, setReasoningValid] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [confirmStartOverOpen, setConfirmStartOverOpen] = useState(false);

  useEffect(() => {
    const controller = createLabTextConversationController({
      storage: client.storage,
      ai: client.ai,
      now: () => new Date(clock.now()).toISOString(),
      createTurnId: () => createNimiClientId('lab-conversation'),
      onState: setState,
      getAIConfig: () => client.aiConfig.get(),
    });
    setSession(controller);
    setState(controller.getState());
    void controller.load();
    // Closing the page stops a reply still streaming; it is not saved.
    return () => controller.dispose();
  }, [client, clock]);

  const { conversation, pending, saving, loadError, lastRequest, notices } = state;
  const busy = !!pending || saving || switching;
  const messages = conversation?.messages ?? [];
  const saved = labTextConversationContinuity(state.saved?.messages ?? []);
  const displayed: readonly LabConversationDisplayMessage[] = [
    ...messages,
    ...(pending ? [
      { id: 'pending:user', role: 'user' as const, text: pending.userText },
      { id: 'pending:assistant', role: 'assistant' as const, text: pending.text, status: 'generating' as const },
    ] : []),
  ];

  const send = () => {
    if (!transportConnected || !runTarget.canDispatch || !reasoningValid || !session?.send(draft, reasoning)) return;
    setDraft('');
  };

  const noticeText = (notice: LabTextConversationNotice) => {
    switch (notice.type) {
      case 'turn-failed': return t('CapabilityTests.textConversation.turnFailed', { code: notice.code, detail: notice.detail });
      case 'turn-too-large': return t('CapabilityTests.textConversation.turnTooLarge', { size: kib(notice.bytes), limit: kib(LAB_TEXT_CONVERSATION_MAX_BYTES) });
      case 'save-failed': return t('CapabilityTests.textConversation.saveFailed', { detail: notice.detail });
      case 'context-reset': return t('CapabilityTests.textConversation.contextReset');
    }
  };

  return (
    <div className="lab-realtime lab-conversation" data-testid="lab-text-conversation">
      <header className="lab-realtime__head">
        <div>
          <h1>{t('CapabilityTests.textConversation.title')}</h1>
          <p>{t('CapabilityTests.textConversation.intro')}</p>
        </div>
        <div className="lab-realtime__head-actions">
          <StatusBadge tone={runTarget.canDispatch ? 'success' : 'warning'} shape="dot">{runTarget.intentLabel}</StatusBadge>
          <Button type="button" size="sm" tone="secondary" disabled={switching} onClick={async () => {
            setSwitching(true);
            await session?.stopAndWait();
            setSwitching(false);
            openLabModelSettings('text.generate');
          }}>{t(pending ? 'CapabilityTests.textConversation.stopAndConfigure' : 'CapabilityTests.textConversation.configure')}</Button>
        </div>
      </header>
      {!runTarget.canDispatch ? <InlineAlert tone="warning">{runTarget.detail}</InlineAlert> : null}
      {loadError ? <InlineAlert tone="danger">{t('CapabilityTests.textConversation.loadFailed', { detail: loadError })}</InlineAlert> : null}

      <LabConversationTranscript messages={displayed} loading={conversation === null} />

      <section className="lab-realtime__card" aria-label={t('CapabilityTests.textConversation.composer')}>
        <LabReasoningControls value={reasoning} onChange={setReasoning} onValidityChange={setReasoningValid} disabled={busy} />
        {conversation?.contextStart ? <InlineAlert tone="info">{t('CapabilityTests.textConversation.contextReset')}</InlineAlert> : null}
        <TextareaField
          rows={3}
          value={draft}
          disabled={busy || conversation === null || !!loadError}
          placeholder={t('CapabilityTests.textConversation.placeholder')}
          aria-label={t('CapabilityTests.textConversation.composer')}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat && transportConnected && draft.trim() && reasoningValid && !busy && conversation !== null && !loadError && runTarget.canDispatch) send();
          }}
        />
        <div className="lab-realtime__row">
          <Button type="button" size="sm" tone="primary"
            disabled={!transportConnected || !draft.trim() || !reasoningValid || busy || conversation === null || !!loadError || !runTarget.canDispatch}
            onClick={send}>
            {t('CapabilityTests.textConversation.send')}
          </Button>
          <Button type="button" size="sm" tone="secondary" disabled={!pending} onClick={() => session?.stop()}>
            {t('CapabilityTests.textConversation.stop')}
          </Button>
          <Button type="button" size="sm" tone="ghost" disabled={!transportConnected || conversation === null} onClick={() => {
            if (displayed.length > 0 && !loadError) setConfirmStartOverOpen(true);
            else void session?.startOver();
          }}>
            {t('CapabilityTests.textConversation.startOver')}
          </Button>
        </div>
        {notices.filter((notice) => notice.type !== 'context-reset').map((notice) => (
          <InlineAlert key={notice.type} tone="warning">{noticeText(notice)}</InlineAlert>
        ))}
        <LabConversationExport key={messages[0]?.id ?? 'empty'} document={conversation} disabled={busy || !!loadError} filename="lab-text-conversation.json" />
      </section>

      <details className="lab-realtime__card">
        <summary>{t('CapabilityTests.textConversation.details')}</summary>
        <p className="lab-realtime__meta">{t('CapabilityTests.textConversation.surface')}: <code>{registration.runtimeMethod}</code></p>
        <p className="lab-realtime__meta">{t('CapabilityTests.textConversation.savedContinuity', { items: saved.items, bytes: saved.bytes })}</p>
        {lastRequest ? (
          <p className="lab-realtime__meta" data-testid="lab-text-conversation-last-request">
            {t('CapabilityTests.textConversation.lastRequest', lastRequest)}
            {lastRequest.omitted > 0 ? ` ${t('CapabilityTests.textConversation.windowOmitted', { omitted: lastRequest.omitted })}` : ''}
          </p>
        ) : null}
        <p className="lab-realtime__meta">{t('CapabilityTests.textConversation.continuityNote')}</p>
      </details>

      <ConfirmDialog
        open={confirmStartOverOpen}
        title={t('CapabilityTests.textConversation.confirmStartOverTitle')}
        message={t('CapabilityTests.textConversation.confirmStartOverMessage')}
        confirmLabel={t('CapabilityTests.textConversation.startOver')}
        cancelLabel={t('Common.cancel')}
        confirmTone="danger"
        onConfirm={() => {
          setConfirmStartOverOpen(false);
          void session?.startOver();
        }}
        onClose={() => setConfirmStartOverOpen(false)}
      />
    </div>
  );
}
