import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { emptyDraft, workText, type OmniDraft, type PendingDelivery, type WorkInput } from './omni-draft.js';
import type { HomePartner, HomePartnerState, PersonalClient } from './use-home-partners.js';
import type { WorkDetail } from './use-home-work.js';
import type { WorkReview } from './work-delivery.js';

export function useWorkDelivery({
  personal, state, draft, setDraft, task, refresh, pending, setPending, partner, resolve, busy, setBusy, connecting, error, zh, dismiss, openWorkbench,
}: {
  personal: PersonalClient | null; state: HomePartnerState; partner: HomePartner | null; resolve: HomePartnerState['resolve'];
  draft: OmniDraft; setDraft: Dispatch<SetStateAction<OmniDraft>>; task?: WorkDetail | null; refresh(): void;
  pending?: PendingDelivery; setPending(value?: PendingDelivery): void;
  openWorkbench?(workSessionRef: string): void;
  busy: boolean; setBusy(value: boolean): void; connecting: boolean; error(text: string): void; zh: boolean; dismiss(): void;
}) {
  const [review, setReview] = useState<WorkReview>();
  const [checking, setChecking] = useState<{ client: PersonalClient; request: PendingDelivery }>();
  const active = useRef(personal);
  const [uploaded] = useState(() => new WeakMap<File, string>());
  useEffect(() => {
    active.current = personal;
    setReview(undefined);
    return () => { active.current = null; };
  }, [personal]);

  function accepted(original: OmniDraft, workSessionRef: string) {
    setPending();
    setReview(undefined);
    for (const file of original.files) uploaded.delete(file);
    if (original.target?.kind === 'inbox' || original.target?.kind === 'split' && original.target.eventSeq) dismiss();
    setDraft(current => current === original
      ? { ...emptyDraft, mode: 'work', target: { kind: 'work', workSessionRef } }
      : current);
    refresh();
  }

  // No write on reconnect. A missing receipt leaves the editable draft and a
  // separate, explicit choice to continue this exact request.
  useEffect(() => {
    if (!personal || !pending || busy || connecting || review) return;
    const controller = new AbortController();
    const { signal } = controller;
    setChecking({ client: personal, request: pending });
    void personal.lookup(pending.input.requestId, { signal }).then(receipt => {
      if (!signal.aborted && receipt?.kind === 'submitted') accepted(pending.draft, receipt.workSessionRef);
    }, () => {}).finally(() => { if (!signal.aborted) setChecking(undefined); });
    return () => controller.abort();
  }, [personal, pending, busy, connecting, review]);

  async function prepare() {
    if (!personal || busy) return;
    error('');
    const original = draft;
    setBusy(true);
    try {
      const receiver = original.target?.kind === 'work' ? task?.handoffReceiver : await personal.selectedReceiver();
      if (active.current !== personal) return;
      if (!receiver?.displayName) {
        error(original.target?.kind === 'work'
          ? zh ? '原接收应用不可用，请在主电脑检查。' : 'Check the original receiving app on your PC.'
          : zh ? '请先在主电脑选择接收新工作的应用。' : 'Choose a receiving app on the primary PC first.');
        return;
      }
      setReview({ receiver });
    } catch {
      if (active.current === personal) error(zh ? '无法确认接收应用，请检查连接。' : 'Could not confirm the receiving app. Check your connection.');
    } finally {
      if (active.current === personal) setBusy(false);
    }
  }

  async function confirm(retry?: PendingDelivery) {
    if (!personal || busy || (!review && !retry)) return;
    setBusy(true);
    error('');
    const original = retry?.draft ?? draft;
    // A rejected new request cannot settle an earlier, unconfirmed handoff.
    const previous = retry ? undefined : pending;
    let submission: PendingDelivery | undefined;
    try {
      const choice = retry ? state.partners.find(p => p.agentBinding === retry.agentBinding) : partner;
      if (!choice) throw new Error('Unavailable partner');
      const agent = await resolve(choice);
      if (active.current !== personal) return;
      let input: WorkInput;
      if (retry) {
        input = { ...retry.input, agentHandle: agent.agentHandle };
      } else {
        const ids: string[] = [];
        for (const file of original.files) {
          let artifactId = uploaded.get(file);
          if (!artifactId) {
            const content = new Uint8Array(await file.arrayBuffer());
            if (active.current !== personal) return;
            const attachment = await personal.uploadAttachment({ displayName: file.name, mimeType: file.type || 'application/octet-stream', content });
            if (active.current !== personal) return;
            artifactId = attachment.artifactId;
            uploaded.set(file, artifactId);
          }
          ids.push(artifactId);
        }
        const { target, workspace } = original;
        const common = {
          agentHandle: agent.agentHandle, requestId: crypto.randomUUID(), workArtifactIds: ids,
          confirmedHandoffReceiverRef: review!.receiver.activitySourceRef,
          workspace: workspace ? { root: workspace, writable: true } : undefined,
        };
        input = target?.kind === 'split'
          ? { ...common, split: { workSessionRef: target.workSessionRef,
            ...(target.outboxId ? { outboxId: target.outboxId } : { eventSeq: target.eventSeq! }) } }
          : { ...common, text: workText(original), workSessionRef: target?.kind === 'work' ? target.workSessionRef : undefined,
            createNew: review!.createNew || !!workspace || target?.kind === 'excerpt',
            inbox: target?.kind === 'inbox' ? { workSessionRef: target.workSessionRef, maxSeq: target.maxSeq, turnRefs: target.turnRefs } : undefined };
      }
      submission = { input, agentBinding: agent.agentBinding, draft: original,
        includedWithHome: retry ? retry.includedWithHome : review!.receiver.includedWithHome };
      setPending(submission);
      const result = await personal.submitWork(input);
      if (active.current !== personal) return;
      if (result.kind === 'candidates') {
        setPending(previous);
        if (review) setReview({ ...review, candidates: result.candidates });
        else error(zh ? '有相似工作，请重新选择交办目标。' : 'Similar tasks found. Review the destination again.');
        return;
      }
      accepted(original, result.workSessionRef);
      // A lookup on reconnect never launches anything. Only the local user's
      // explicit confirmation opens their included workbench.
      if (submission.includedWithHome) openWorkbench?.(result.workSessionRef);
    } catch (cause) {
      if (active.current !== personal) return;
      setReview(undefined);
      const code = (cause as { reasonCode?: string }).reasonCode;
      if (submission && (!code || /TIMEOUT|DEADLINE|UNAVAILABLE|CANCEL|ABORT|DISCONNECT|NETWORK/i.test(code))) return;
      if (submission) setPending(previous);
      if (code === 'APP_STORAGE_QUOTA_EXCEEDED') {
        error(zh ? '主电脑的文件暂存空间已满。请减少文件或稍后再试，草稿已保留。'
          : 'Temporary file storage on your PC is full. Remove some files or try again later. Your draft is here.');
        return;
      }
      if (code === 'ARTIFACT_NOT_FOUND') {
        for (const file of original.files) uploaded.delete(file);
        error(zh ? '上传的文件已失效。再次确认交办时会重新上传。'
          : 'The uploaded files are no longer available. Confirm the task again to upload them again.');
        return;
      }
      error(code === 'AGENT_SESSION_CONFLICT'
        ? zh ? '工作或接收应用已变化，请重新确认。' : 'Task or receiving app changed. Review it again.'
        : code === 'HOME_CHARACTER_UNAVAILABLE'
          ? zh ? '暂时无法建立 nimi，请选择其他伙伴。' : 'nimi is unavailable. Choose another partner.'
          : zh ? '未能交办，草稿已保留。请检查原伙伴、接收应用和文件。' : 'Task not sent. Check the partner, app and files. Your draft is here.');
    } finally {
      if (active.current === personal) setBusy(false);
    }
  }
  function chooseCandidate(ref?: string) {
    if (!ref && review) { setReview({ receiver: review.receiver, createNew: true }); return; }
    if (ref) setDraft(current => ({ ...current, target: { kind: 'work', workSessionRef: ref } }));
    setReview(undefined);
  }
  return { review, cancel: () => setReview(undefined), prepare, confirm, chooseCandidate,
    checking: checking?.client === personal && checking.request === pending && !busy && !connecting && !review };
}
