import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { NimiLocalAppConversationClient } from '@nimiplatform/kit/core/sdk-contract';
import type {
  AppConversationHostPort, AppConversationHostUnavailable, LocalAppConversationScope,
} from '@nimiplatform/kit/features/chat/headless';

type Phase = 'starting' | 'recording' | 'transcribing';

export function usePartnerVoice({
  voiceInput, conversation, scope, draft, onDraft, onError, zh,
}: {
  voiceInput: AppConversationHostPort['voiceInput'];
  conversation?: NimiLocalAppConversationClient;
  scope?: LocalAppConversationScope;
  draft: string;
  onDraft(text: string): void;
  onError(message: string, cause?: unknown): void;
  zh: boolean;
}) {
  const [phase, setPhase] = useState<Phase>();
  const active = useRef<AbortController | null>(null);
  const revision = useRef(0);
  useLayoutEffect(() => { revision.current++; }, [draft]);
  const cancel = useCallback(() => {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setPhase(undefined);
    void voiceInput.cancel();
  }, [voiceInput]);
  useLayoutEffect(() => () => cancel(), [scope, conversation, cancel]);

  async function start() {
    if (!scope || active.current) return;
    const action = new AbortController();
    active.current = action;
    setPhase('starting');
    onError('');
    const unavailable = ({ reasonCode }: AppConversationHostUnavailable) => {
      if (action.signal.aborted) return;
      cancel();
      if (reasonCode === 'RECORDING_CANCELLED') return;
      onError(reasonCode === 'MICROPHONE_PERMISSION_DENIED'
        ? zh ? '请允许此页面使用麦克风后再录音。' : 'Allow microphone access for this page to record.'
        : reasonCode === 'MICROPHONE_RECORDING_LIMIT_EXCEEDED'
          ? zh ? '录音超过 5 分钟，请缩短后重录。' : 'Recording reached the five-minute limit. Try a shorter recording.'
          : zh ? '录音不可用，请检查麦克风后重试。' : 'Could not record. Check your microphone and try again.');
    };
    const result = await voiceInput.start(unavailable);
    if (action.signal.aborted) return;
    if (result.status === 'unavailable') unavailable(result);
    else setPhase('recording');
  }

  async function transcribe() {
    const action = active.current;
    if (!action || !scope || !conversation || phase !== 'recording') return;
    const original = revision.current;
    setPhase('transcribing');
    try {
      const recorded = await voiceInput.finish();
      if (action.signal.aborted) return;
      if (recorded.status === 'unavailable') {
        onError(zh ? '未能读取录音，请重新录制。' : 'Could not read the recording. Record again.');
        return;
      }
      const { text } = await conversation.transcribeVoice({
        ...scope, requestId: crypto.randomUUID(), mimeType: recorded.mimeType, audioBytes: recorded.bytes,
      }, { signal: action.signal });
      if (action.signal.aborted) return;
      if (original !== revision.current) {
        onError(zh ? '草稿已更改，未添加这次转写。' : 'The draft changed, so this transcription was not added.');
      } else if (text) onDraft(draft ? draft + '\n' + text : text);
      else onError(zh ? '未识别出语音，请重新录制。' : 'No speech detected. Record again.');
    } catch (cause) {
      if (!action.signal.aborted) onError(zh ? '未能转写录音，请检查主电脑的语音设置。' : 'Could not transcribe. Check voice settings on your PC.', cause);
    } finally {
      if (!action.signal.aborted) {
        active.current = null;
        setPhase(undefined);
      }
    }
  }

  return { phase, start, transcribe, cancel };
}
