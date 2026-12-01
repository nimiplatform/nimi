export interface ZhiyuHandoffBriefPoint {
  readonly id: string;
  readonly text: string;
  readonly selected: boolean;
}

export interface ZhiyuHandoffBriefDraft {
  readonly partnerName: string;
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes: string;
  readonly stayedInZhiyuNotice: string;
}

export interface ZhiyuHandoffSubmitPayload {
  readonly agentHandle: string;
  readonly requestId: string;
  readonly text: string;
  readonly handoffBriefText: string;
}

export type ZhiyuHandoffOutcome =
  | 'ACCEPTED'
  | 'AMBIGUOUS_CANDIDATES'
  | 'DEFERRED_BODY_OFFLINE'
  | 'UNSPECIFIED';

export interface ZhiyuHandoffSubmitResult {
  readonly outcome?: ZhiyuHandoffOutcome;
  readonly resolvedWorkSessionRef: string;
  readonly sessionKind: string;
  readonly ownerBodyKind: string;
  readonly routeReason?: string;
  readonly deduplicated: boolean;
}

export interface ZhiyuHarnessHandoffBridge {
  submit(payload: ZhiyuHandoffSubmitPayload): Promise<ZhiyuHandoffSubmitResult>;
}

export const NAMED_HARNESS_APP_ID = 'nimi.harness';
export const NAMED_HARNESS_DISPLAY_NAME = 'Nimi Harness';
export const MAX_HANDOFF_BRIEF_CHARS = 4000;
export const MAX_HANDOFF_TEXT_CHARS = 2000;

export function countUnicodeCodePoints(value: string): number {
  return Array.from(value).length;
}

export function sliceUnicodeCodePoints(value: string, maxCodePoints: number): string {
  return Array.from(value).slice(0, maxCodePoints).join('');
}

const DEFAULT_STAYED_NOTICE = '原始陪伴聊天记录、日常闲聊与情绪上下文保留在织羽，仅发送上方你编辑并确认后的简报。';

export function hasZhiyuHarnessHandoffBridge(injectedBridge?: ZhiyuHarnessHandoffBridge): boolean {
  const bridge = injectedBridge ?? (typeof window !== 'undefined' ? window.__nimiZhiyuHarnessHandoff : undefined);
  return Boolean(bridge && typeof bridge.submit === 'function');
}

export function formatHandoffBriefPreview(input: {
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes?: string;
}): string {
  const goal = input.goal.trim();
  const checkedPoints = input.points
    .filter((pt) => pt.selected && pt.text.trim().length > 0)
    .map((pt) => pt.text.trim());
  const notes = (input.extraNotes ?? '').trim();

  const lines: string[] = [];
  if (goal) {
    lines.push(`任务目标：${goal}`);
  }
  if (checkedPoints.length > 0) {
    lines.push('交接要点：');
    for (const point of checkedPoints) {
      lines.push(`- ${point}`);
    }
  }
  if (notes) {
    lines.push(`补充说明：${notes}`);
  }
  return lines.join('\n');
}

function randomRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `zhiyu-handoff-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Builds an editable, opt-in handoff brief draft for transferring a concrete work goal from
 * Zhiyu (pure companion) to Nimi Harness (PC work body) without ever dumping raw chat transcripts.
 * @nimi-authority: rule.nimi.zhiyu.local-partner-surface.harness-brief-handoff
 */
export function buildEditableHandoffBriefDraft(input: {
  readonly partnerName: string;
  readonly currentDraft?: string;
  readonly recentTopicHints?: readonly string[];
}): ZhiyuHandoffBriefDraft {
  const goal = sliceUnicodeCodePoints((input.currentDraft ?? '').trim(), 300);
  const points: ZhiyuHandoffBriefPoint[] = [];
  const seen = new Set<string>();
  for (const raw of input.recentTopicHints ?? []) {
    const cleaned = sliceUnicodeCodePoints(raw.replace(/\s+/gu, ' ').trim(), 140);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    points.push({
      id: `pt-${points.length + 1}`,
      text: cleaned,
      selected: false,
    });
    if (points.length >= 5) break;
  }
  return {
    partnerName: input.partnerName.trim() || '当前伙伴',
    goal,
    points,
    extraNotes: '',
    stayedInZhiyuNotice: DEFAULT_STAYED_NOTICE,
  };
}

/**
 * Composes the strict controlled payload sent to Runtime RouteAndSubmitInput.
 * Only checked & user-edited fields enter `handoffBriefText`; raw companion transcripts are never included.
 */
export function composeHandoffBriefPayload(input: {
  readonly agentHandle: string;
  readonly goal: string;
  readonly points: readonly ZhiyuHandoffBriefPoint[];
  readonly extraNotes?: string;
  readonly requestId?: string;
}): ZhiyuHandoffSubmitPayload {
  const agentHandle = input.agentHandle.trim();
  if (!agentHandle) {
    throw new Error('请先选择一位本地伙伴后再转交电脑工作台。');
  }
  const goal = input.goal.trim();
  const checkedPoints = input.points
    .filter((pt) => pt.selected && pt.text.trim().length > 0)
    .map((pt) => pt.text.trim());
  const notes = (input.extraNotes ?? '').trim();

  if (!goal && checkedPoints.length === 0 && !notes) {
    throw new Error(`请填写要交给 ${NAMED_HARNESS_DISPLAY_NAME} 办理的目标，或至少勾选一条简报要点。`);
  }

  const handoffBriefText = formatHandoffBriefPreview({ goal, points: input.points, extraNotes: notes });
  const briefCodePoints = countUnicodeCodePoints(handoffBriefText);
  if (briefCodePoints > MAX_HANDOFF_BRIEF_CHARS) {
    throw new Error(
      `简报内容超过 ${MAX_HANDOFF_BRIEF_CHARS} 字上限（当前 ${briefCodePoints} 字），请精简或删减草稿后再确认交给 ${NAMED_HARNESS_DISPLAY_NAME}。`,
    );
  }
  const text = goal || checkedPoints[0] || notes;
  const textCodePoints = countUnicodeCodePoints(text);
  if (textCodePoints > MAX_HANDOFF_TEXT_CHARS) {
    throw new Error(
      `任务目标或首条内容超过 ${MAX_HANDOFF_TEXT_CHARS} 字上限（当前 ${textCodePoints} 字），请精简后再确认交给 ${NAMED_HARNESS_DISPLAY_NAME}。`,
    );
  }

  return {
    agentHandle,
    requestId: input.requestId?.trim() || randomRequestId(),
    text,
    handoffBriefText,
  };
}

declare global {
  interface Window {
    readonly __nimiZhiyuHarnessHandoff?: ZhiyuHarnessHandoffBridge;
  }
}

export async function submitZhiyuHarnessHandoff(
  payload: ZhiyuHandoffSubmitPayload,
  injectedBridge?: ZhiyuHarnessHandoffBridge,
): Promise<ZhiyuHandoffSubmitResult> {
  const bridge = injectedBridge ?? (typeof window !== 'undefined' ? window.__nimiZhiyuHarnessHandoff : undefined);
  if (!bridge || typeof bridge.submit !== 'function') {
    throw new Error('当前织羽运行环境未连接本机 Harness 转交通道，请先在 Nimi Home 中启动并保持连接。');
  }
  return bridge.submit(payload);
}
