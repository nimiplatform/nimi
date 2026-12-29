import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { RealmChatTimelineMessage } from '@nimiplatform/kit/features/chat/realm';
import { Button, InlineAlert, OverlayShell, TextareaField } from '@nimiplatform/kit/ui';
import { useAppStoreApi } from '../../app-shell/providers/app-store.js';
import { captureAccountActionScope } from '../../app-shell/providers/account-action-scope.js';
import { useDesktopRendererSdk } from '../../renderer/binding-context.js';
import { RelationshipActionsMenu } from '../relationship/relationship-actions-menu.js';
import { chatQueryKeys } from './data/chat-query.js';
import { applyChatUpdate } from './data/chat-update.js';

const RECALL_WINDOW_MS = 3 * 60 * 1000;

export function OwnMessageActions({ message }: { message: RealmChatTimelineMessage }) {
  const { t } = useTranslation();
  const sdk = useDesktopRendererSdk();
  const store = useAppStoreApi();
  const queries = useQueryClient();
  const [action, setAction] = useState<'edit' | 'recall' | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const operation = useRef<ReturnType<typeof captureAccountActionScope>>(null);
  const deadline = Date.parse(message.createdAt) + RECALL_WINDOW_MS;
  const [now, setNow] = useState(Date.now);
  const canRecall = Number.isFinite(deadline) && now <= deadline;
  const canEdit = message.type === 'TEXT';

  useEffect(() => {
    if (!canRecall) return;
    const remaining = Math.max(0, deadline - Date.now() + 1);
    const timer = setTimeout(() => setNow(Date.now()), action === 'recall' ? Math.min(1000, remaining) : remaining);
    return () => clearTimeout(timer);
  }, [action, canRecall, deadline, now]);
  useEffect(() => () => operation.current?.dispose(), []);

  const submit = async () => {
    if (!action || operation.current) return;
    const scope = captureAccountActionScope(store);
    if (!scope || scope.accountId !== message.senderId) {
      scope?.dispose();
      setError(t('Profile.accountUnavailable'));
      return;
    }
    const text = draft.trim();
    if ((action === 'edit' && (!canEdit || !text)) || (action === 'recall' && Date.now() > deadline)) {
      scope.dispose();
      setNow(Date.now());
      return;
    }
    operation.current = scope;
    setPending(true);
    setError('');
    try {
      const path = { chatId: message.chatId, messageId: message.id };
      const chats = sdk.realm().humanChats;
      if (action === 'edit') await chats.editMessage({ path, body: { text, payload: { content: text } } }, { signal: scope.signal });
      else await chats.recallMessage({ path }, { signal: scope.signal });
      if (!scope.isCurrent()) return;
      setAction(null);
      if (action === 'recall') await applyChatUpdate(queries, sdk.offline, scope, path);
      if (!scope.isCurrent()) return;
      const keys = chatQueryKeys(scope, message.chatId);
      await Promise.all(Object.values(keys).map(queryKey => queries.invalidateQueries({ queryKey })));
    } catch (cause) {
      if (scope.isCurrent()) {
        const expired = action === 'recall' && (Date.now() > deadline || /after 3 minutes/i.test(cause instanceof Error ? cause.message : ''));
        setError(t(expired ? 'ChatTimeline.recallExpired' : 'ChatTimeline.changeFailed'));
        if (expired) setNow(deadline + 1);
      }
    } finally {
      if (scope.isCurrent()) setPending(false);
      scope.dispose();
      operation.current = null;
    }
  };

  return <>
    {canEdit || canRecall ? <RelationshipActionsMenu label={t('Chat.rail.messageActions')} items={[
      ...(canEdit ? [{ id: 'edit', label: t('ChatTimeline.editMessage'), onSelect: () => {
        setDraft(message.text || (message.payload && 'content' in message.payload ? String(message.payload.content ?? '') : ''));
        setError('');
        setAction('edit');
      } }] : []),
      ...(canRecall ? [{ id: 'recall', label: t('ChatTimeline.recallMessage'), onSelect: () => {
        setNow(Date.now());
        setError('');
        setAction('recall');
      } }] : []),
    ]} /> : null}
    {action ? <OverlayShell kind="dialog" open onClose={() => { if (!pending) setAction(null); }} closeLabel={t('Common.close')}
      title={t(action === 'edit' ? 'ChatTimeline.editMessage' : 'ChatTimeline.recallMessage')}
      footer={<div className="flex justify-end gap-2">
        <Button tone="secondary" disabled={pending} onClick={() => setAction(null)}>{t('Common.cancel')}</Button>
        <Button disabled={pending || (action === 'edit' ? !draft.trim() : !canRecall)} loading={pending} onClick={() => void submit()}>
          {t(action === 'edit' ? 'Common.save' : 'ChatTimeline.recallMessage')}
        </Button>
      </div>}>
      {action === 'edit'
        ? <TextareaField aria-label={t('ChatTimeline.editMessage')} rows={4} disabled={pending} value={draft} onChange={event => setDraft(event.target.value)} />
        : <p>{canRecall ? t('ChatTimeline.recallRemaining', { seconds: Math.ceil((deadline - now) / 1000) }) : t('ChatTimeline.recallExpired')}</p>}
      {error && !(action === 'recall' && !canRecall) ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
    </OverlayShell> : null}
  </>;
}
