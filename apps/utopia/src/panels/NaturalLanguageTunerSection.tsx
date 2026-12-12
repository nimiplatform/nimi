import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { NimiShellElement, NimiShellEvents } from '@nimiplatform/app-shell';
import { Button, InlineAlert, TextareaField } from '@nimiplatform/kit/ui';
import type { NimiAppRuntimeClient, NimiUtopiaSnapshot, NimiUtopiaUpdateIntent } from '@nimiplatform/sdk/app';
import { SparkleStarIcon } from '../components/UtopiaIcons.js';
import {
  MAX_NL_TUNER_INPUT_CHARS,
  UTOPIA_MAIN_AI_SLOT_ID,
  compileNaturalLanguageTuning,
  createTuningPreviewGate,
  tuningPreviewMatches,
  type BoundTuningDraft,
} from '../domain/nl-tuner-compiler.js';
import { SCENERY_KIND_LABELS } from '../domain/visit-journal.js';

function revealTuningResult(element: HTMLElement | null) {
  element?.scrollIntoView({ block: 'nearest' });
}

function buildTuningInspirationPrompts(snapshot: NimiUtopiaSnapshot): readonly { label: string; prompt: string }[] {
  const chips: { label: string; prompt: string }[] = [];
  const firstParam = snapshot.habitat.parameters[0];
  const currentVal = firstParam ? (snapshot.parameterValues[firstParam.key] ?? firstParam.defaultValue) : null;
  const altOpt = firstParam?.options.find((o) => o.value !== currentVal) ?? firstParam?.options[0];
  const firstPreset = snapshot.habitat.eventPresets[0];
  const secondPreset = snapshot.habitat.eventPresets[1];

  if (altOpt && firstPreset) {
    chips.push({
      label: `${altOpt.label} ＋ ${firstPreset.label}`,
      prompt: `把${firstParam!.label}调成「${altOpt.label}」，再点亮「${firstPreset.label}」持续两小时`,
    });
  } else if (altOpt) {
    chips.push({
      label: `切换为「${altOpt.label}」`,
      prompt: `让${snapshot.habitat.title}变为${altOpt.label}`,
    });
  }

  if (secondPreset) {
    chips.push({
      label: `${secondPreset.label}`,
      prompt: `添一处「${secondPreset.label}」风物景象，持续三小时`,
    });
  }

  const firstPlace = snapshot.habitat.places[0];
  if (firstPlace) {
    chips.push({
      label: `${firstPlace.name}夜空星雨`,
      prompt: `让${firstPlace.name}上空掠过一阵清亮流星雨，持续两小时`,
    });
  }

  return chips.slice(0, 3);
}

export function NaturalLanguageTunerSection(props: {
  readonly shell: NimiShellElement;
  readonly aiClient: NimiAppRuntimeClient['ai'];
  readonly snapshot: NimiUtopiaSnapshot;
  readonly busy: boolean;
  readonly onCommitTuning: (intent: Extract<NimiUtopiaUpdateIntent, { readonly kind: 'apply-tuning' }>, expectedRevision: string) => Promise<boolean>;
}) {
  const { shell, aiClient, snapshot, busy, onCommitTuning } = props;

  const [prompt, setPrompt] = useState('');
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [previewDraft, setPreviewDraft] = useState<BoundTuningDraft | null>(null);
  const previewGate = useMemo(createTuningPreviewGate, []);
  const currentSnapshot = useRef(snapshot);
  currentSnapshot.current = snapshot;

  const invalidatePreview = useCallback(() => {
    previewGate.invalidate();
    setPreviewDraft(null);
    setCompileError(null);
    setCompiling(false);
  }, [previewGate]);

  const subscribe = useCallback((notify: () => void) => {
    const onSlotChange = ({ detail }: NimiShellEvents['nimi:slot-change']) => {
      if (detail.slotId !== UTOPIA_MAIN_AI_SLOT_ID) return;
      // A settings write can change generation defaults without changing the model label.
      invalidatePreview();
      notify();
    };
    shell.addEventListener('nimi:slot-change', onSlotChange);
    return () => shell.removeEventListener('nimi:slot-change', onSlotChange);
  }, [shell, invalidatePreview]);
  const slot = useSyncExternalStore(subscribe, () => shell.getSlotState(UTOPIA_MAIN_AI_SLOT_ID));

  useEffect(() => {
    invalidatePreview();
    return () => previewGate.invalidate();
  }, [invalidatePreview, previewGate, snapshot.revision, snapshot.habitatActivationId, snapshot.contentDigest]);

  const configured = slot?.posture === 'local-configured'
    || slot?.posture === 'external-configured'
    || slot?.posture === 'cloud-configured';
  const inspirationChips = useMemo(() => buildTuningInspirationPrompts(snapshot), [snapshot]);

  const editPrompt = (next: string) => {
    if (next === prompt) return;
    invalidatePreview();
    setPrompt(next);
  };

  const handleGeneratePreview = async () => {
    if (!configured || compiling || busy || !prompt.trim()) return;
    setCompiling(true);
    setCompileError(null);
    // Clear any stale preview immediately so an older draft cannot be confirmed while compiling a new one.
    setPreviewDraft(null);
    const ticket = previewGate.begin(snapshot);
    try {
      const draft = await compileNaturalLanguageTuning({
        prompt,
        habitat: snapshot.habitat,
        currentParameterValues: snapshot.parameterValues,
        aiClient,
        signal: ticket.signal,
      });
      if (previewGate.isCurrent(ticket, currentSnapshot.current)) {
        setPreviewDraft({ ...draft, basis: ticket.basis });
      }
    } catch (err) {
      if (previewGate.isCurrent(ticket, currentSnapshot.current)) {
        setCompileError(err instanceof Error ? err.message : '未能解析这段风物描述，请稍后重试。');
      }
    } finally {
      if (previewGate.isCurrent(ticket, currentSnapshot.current)) setCompiling(false);
    }
  };

  const handleConfirmApply = async () => {
    if (!previewDraft?.commitIntent || busy || compiling) return;
    if (!tuningPreviewMatches(previewDraft.basis, currentSnapshot.current)) {
      setPreviewDraft(null);
      setCompileError('洞天设置已改变，请重新生成并核对预览。');
      return;
    }
    const ok = await onCommitTuning(previewDraft.commitIntent, previewDraft.basis.revision);
    if (ok) {
      setPreviewDraft(null);
      setPrompt('');
    }
  };

  const formatDurationLabel = (mins: number): string => {
    if (mins % 60 === 0) return `${mins / 60} 小时`;
    if (mins > 60) return `${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`;
    return `${mins} 分钟`;
  };

  return (
    <section className="utopia-card-section" aria-labelledby="nl-tuner-heading">
      <div className="utopia-section-header utopia-tuner-header">
        <div className="utopia-section-title-pair">
          <SparkleStarIcon size={14} />
          <h3 id="nl-tuner-heading">一句话营造风物</h3>
        </div>
        <nimi-model-pill slot-id={UTOPIA_MAIN_AI_SLOT_ID} />
      </div>

      {!configured && (
        <p className="utopia-causal-note" role="status">
          {!slot || slot.posture === 'not-configured'
            ? '选好模型后即可生成预览。手动调节和点亮风物无需模型。'
            : '当前模型暂不可用。点击模型查看原因或更换模型，草稿会保留。'}
        </p>
      )}
      <div className="utopia-nl-active-box">
        {inspirationChips.length > 0 && (
          <div className="utopia-icebreaker-row" role="group" aria-label="风物营造灵感示例">
            {inspirationChips.map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={compiling || busy}
                className="utopia-icebreaker-chip"
                onClick={() => editPrompt(chip.prompt)}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}

        <TextareaField
          aria-label="自然语言洞天风物描述"
          rows={2}
          maxLength={MAX_NL_TUNER_INPUT_CHARS}
          value={prompt}
          disabled={compiling || busy}
          placeholder={`试试输入：让${snapshot.habitat.title}起一阵薄雾，或是添一处持续两小时的风物景象…`}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && prompt.trim()) {
              e.preventDefault();
              void handleGeneratePreview();
            }
          }}
          onChange={(e) => editPrompt(e.currentTarget.value)}
        />
        <div className="utopia-draft-actions">
          <span className="utopia-muted-caption">
            {Array.from(prompt).length}/{MAX_NL_TUNER_INPUT_CHARS} · 预览确认后才生效
          </span>
          <Button
            type="button"
            tone="secondary"
            size="sm"
            disabled={!configured || compiling || busy || !prompt.trim()}
            onClick={() => void handleGeneratePreview()}
          >
            {compiling ? '正在生成预览…' : '生成变更预览'}
          </Button>
        </div>
      </div>

      {compileError && (
        <InlineAlert tone="warning">
          <span ref={revealTuningResult}>{compileError}</span>
        </InlineAlert>
      )}

      {previewDraft && (
        <div ref={revealTuningResult} className="utopia-nl-preview-card" role="region" aria-label="风物变更预览">
          <div className="utopia-section-header">
            <strong>变更预览确认</strong>
            <span className="utopia-muted-caption">{snapshot.habitat.title}</span>
          </div>

          <ul className="utopia-preview-bullet-list">
            {previewDraft.parameterChanges.map((change) => (
              <li key={change.key}>
                <span className="utopia-preview-tag">参数调整</span>
                <span>
                  {change.parameterLabel}：{change.fromLabel} → <strong>{change.toLabel}</strong>
                </span>
              </li>
            ))}

            {previewDraft.newlyOpenedPlaces.length > 0 && (
              <li>
                <span className="utopia-preview-tag is-open">场所开放</span>
                <span>将开放：{previewDraft.newlyOpenedPlaces.map((p) => p.name).join('、')}</span>
              </li>
            )}

            {previewDraft.newlyClosedPlaces.length > 0 && (
              <li>
                <span className="utopia-preview-tag is-warn">场所暂闭</span>
                <span>将暂停开放：{previewDraft.newlyClosedPlaces.map((p) => p.name).join('、')}</span>
              </li>
            )}

            {previewDraft.eventPreview && (
              <li>
                <span className="utopia-preview-tag is-event">即时风物</span>
                <span>
                  确认后立即开启「<strong>{previewDraft.eventPreview.label}</strong>」
                  （{SCENERY_KIND_LABELS[previewDraft.eventPreview.sceneryKind]} · 作用范围：
                  <strong>
                    {previewDraft.eventPreview.placeName
                      ? `指定场所「${previewDraft.eventPreview.placeName}」`
                      : '全洞天'}
                  </strong>
                  ，持续 {formatDurationLabel(previewDraft.eventPreview.durationMinutes)} 后自动消散）
                </span>
              </li>
            )}

            {previewDraft.unsupportedNote && (
              <li>
                <span className="utopia-preview-tag is-note">边界说明</span>
                <span>{previewDraft.unsupportedNote}</span>
              </li>
            )}
          </ul>

          <div className="utopia-draft-actions">
            <Button
              type="button"
              tone="ghost"
              size="sm"
              disabled={busy || compiling}
              onClick={() => setPreviewDraft(null)}
            >
              取消
            </Button>
            {previewDraft.commitIntent && (
              <Button
                type="button"
                tone="primary"
                size="sm"
                disabled={busy || compiling}
                onClick={() => void handleConfirmApply()}
              >
                {busy ? '提交中…' : '确认生效'}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
