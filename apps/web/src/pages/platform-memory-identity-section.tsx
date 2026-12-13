import { useRef, useState } from 'react';
import {
  BellOff,
  BrainCircuit,
  Check,
  Compass,
  Cpu,
  DoorClosed,
  Globe,
  Layers,
  Lock,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type { LandingLocale } from '../landing/i18n/locale.js';
import type { DomainId } from './platform-interactive-sections.js';

// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001a
// @nimi-authority: rule.nimi.platform.core-protocol.p-arch-001b
// @nimi-authority: rule.nimi.cognition.memory.r001
// @nimi-authority: rule.nimi.cognition.memory.r007
// @nimi-authority: rule.nimi.cognition.memory.r008
// @nimi-authority: rule.nimi.runtime.agent-participation.r001
// @nimi-authority: rule.nimi.desktop.agent-projection.r001
// @nimi-authority: rule.nimi.runtime.delegation.r007
// @nimi-authority: rule.nimi.runtime.delegation.r012
// @nimi-authority: rule.nimi.runtime.agent-life.utopia-settings
// @nimi-authority: rule.nimi.runtime.agent-life.shared-activity

export type MindPillarId = 'context' | 'projection' | 'memory' | 'delegation' | 'utopia';

interface DomainAnchorItem {
  id: DomainId;
  badge: string;
  title: string;
  summary: string;
  owns: string;
  boundary: string;
}

interface PillarMeta {
  id: MindPillarId;
  num: string;
  tabTitle: string;
  tabSub: string;
  headline: string;
  premise: string;
  activeDomains: ReadonlyArray<DomainId>;
  todayPath: string;
  futureHorizon: string;
}

const PILLAR_ICONS = {
  context: Compass,
  projection: Layers,
  memory: BrainCircuit,
  delegation: ShieldCheck,
  utopia: Users,
} as const;

const DOMAIN_ICONS = {
  runtime: Cpu,
  cognition: BrainCircuit,
  realm: Globe,
} as const;

const DOMAIN_SHORT_NAMES: Readonly<Record<DomainId, string>> = {
  runtime: 'Runtime',
  cognition: 'Cognition',
  realm: 'Realm',
};

const PRIMARY_PILLAR_FOR_DOMAIN: Readonly<Record<DomainId, MindPillarId>> = {
  runtime: 'delegation',
  cognition: 'memory',
  realm: 'utopia',
};

const MIND_COPY: Readonly<Record<LandingLocale, {
  workbenchAria: string;
  railHeading: string;
  pillarsAria: string;
  todayLabel: string;
  horizonLabel: string;
  foundationHeading: string;
  foundationHint: string;
  domainActiveBadge: string;
  pillars: ReadonlyArray<PillarMeta>;
}>> = {
  zh: {
    workbenchAria: '伙伴的对话、记忆与工作方式',
    railHeading: '伙伴能做什么',
    pillarsAria: '选择核心能力体验交互机制',
    todayLabel: '当前能力',
    horizonLabel: '未来探索',
    foundationHeading: '背后的服务',
    foundationHint: '选择服务查看分工',
    domainActiveBadge: '相关服务',
    pillars: [
      {
        id: 'context',
        num: '01',
        tabTitle: '继续对话',
        tabSub: '接着上次的话题',
        headline: '换个窗口，接着聊',
        premise: '伙伴结合自己的设定、对话摘要和已授权的记忆理解你说的话。',
        activeDomains: ['runtime', 'cognition'],
        todayPath: '在 Home 和织羽中继续同一段伙伴对话。',
        futureHorizon: '让更多已授权的设备也能接上这段对话。',
      },
      {
        id: 'projection',
        num: '02',
        tabTitle: '桌面形象',
        tabSub: '同一位伙伴',
        headline: '让伙伴出现在桌面上',
        premise: '聊天、语音与桌面形象可以围绕同一位伙伴展开。',
        activeDomains: ['runtime', 'realm'],
        todayPath: 'Avatar 可以根据一条语音回复的时间信息同步口型。',
        futureHorizon: '探索副屏、音箱与可穿戴设备上的互动方式。',
      },
      {
        id: 'memory',
        num: '03',
        tabTitle: '记忆与遗忘',
        tabSub: '查看、更正、忘掉',
        headline: '随时查看、更正或删除记忆',
        premise: '查看记忆的来源，更正记错的细节，或让伙伴忘掉一件事。',
        activeDomains: ['cognition'],
        todayPath: '每位伙伴分别保存自己的记忆，遗忘操作也会处理对应的检索索引。',
        futureHorizon: '探索换设备时怎样带走自己选择的记忆。',
      },
      {
        id: 'delegation',
        num: '04',
        tabTitle: '协作与放权',
        tabSub: '分级控制权限',
        headline: '按任务分级授权，外部修改需你确认',
        premise: '在应用内协助创作、查询外部资料，或发起发送与修改时，按不同级别限制可见范围与操作权限。',
        activeDomains: ['runtime'],
        todayPath: '应用内协作不读取私聊记录；涉及外部发送或修改的操作会暂停并等待你确认。',
        futureHorizon: '探索多个伙伴怎样在明确授权下协作。',
      },
      {
        id: 'utopia',
        num: '05',
        tabTitle: 'Utopia 伙伴日常',
        tabSub: '关窗后仍在生活',
        headline: '合上窗口后，伙伴在本地海岛有自己的日常',
        premise: '伙伴拥有独立作息与海岛偶遇，开口即刻让路，也可随时切回独处。',
        activeDomains: ['runtime', 'realm'],
        todayPath: '在 NimiUtopia 里看望伙伴，也可以为伙伴安排独处。',
        futureHorizon: '探索不同作者创造的世界之间怎样建立联系。',
      },
    ],
  },
  en: {
    workbenchAria: 'Companion conversations, memory and work',
    railHeading: 'What companions can do',
    pillarsAria: 'Select a capability to explore how it works',
    todayLabel: 'Today',
    horizonLabel: 'Exploring',
    foundationHeading: 'Services involved',
    foundationHint: 'Choose a service to learn what it does',
    domainActiveBadge: 'In use',
    pillars: [
      {
        id: 'context',
        num: '01',
        tabTitle: 'Conversations',
        tabSub: 'Pick up a thread',
        headline: 'Keep talking in another window',
        premise: 'A companion uses its profile, summaries and permitted memories to follow a conversation.',
        activeDomains: ['runtime', 'cognition'],
        todayPath: 'Continue the same companion conversation in Home or Zhiyu.',
        futureHorizon: 'Continue the same conversation on more authorized devices.',
      },
      {
        id: 'projection',
        num: '02',
        tabTitle: 'Appearance',
        tabSub: 'One companion',
        headline: 'Bring a companion onto your desktop',
        premise: 'Chat, voice and a desktop character can all belong to the same companion.',
        activeDomains: ['runtime', 'realm'],
        todayPath: 'Avatar uses the timing of a voice reply to animate the character’s mouth.',
        futureHorizon: 'Explore interactions on a second screen, a speaker or a wearable.',
      },
      {
        id: 'memory',
        num: '03',
        tabTitle: 'Memory',
        tabSub: 'Review or correct',
        headline: 'Review, correct or erase any memory',
        premise: 'Inspect where a memory came from, correct a detail or ask the companion to forget it.',
        activeDomains: ['cognition'],
        todayPath: 'Each companion has a separate memory store. Forgetting a memory also affects its search indexes.',
        futureHorizon: 'Explore how to take selected memories to a new device.',
      },
      {
        id: 'delegation',
        num: '04',
        tabTitle: 'Delegation',
        tabSub: 'Scoped permissions',
        headline: 'Scoped permissions for every task, approval for changes',
        premise: 'Helping inside an app, reading external tools and making external changes each follow separate access boundaries.',
        activeDomains: ['runtime'],
        todayPath: 'In-app help stays separated from private chats; outbound messages and mutations pause for your approval.',
        futureHorizon: 'Explore how several companions could collaborate with permission.',
      },
      {
        id: 'utopia',
        num: '05',
        tabTitle: 'Utopia Companion Life',
        tabSub: 'Quiet local habitat',
        headline: 'Companions keep a quiet daily life when you close chat',
        premise: 'Companions keep routines and island hangouts on your PC, yielding when you speak or switching to solitude.',
        activeDomains: ['runtime', 'realm'],
        todayPath: 'Visit a companion in NimiUtopia or give them time alone.',
        futureHorizon: 'Explore connections between worlds built by different authors.',
      },
    ],
  },
};

function splitDomainTitle(fullTitle: string): { name: string; role: string } {
  const parts = fullTitle.split('·').map((part) => part.trim());
  if (parts.length >= 2) {
    return { name: parts[0]!, role: parts.slice(1).join(' · ') };
  }
  return { name: fullTitle, role: '' };
}

export function PlatformMemoryIdentitySection({
  locale,
  domains,
  boundaryLabel,
}: {
  locale: LandingLocale;
  domains: ReadonlyArray<DomainAnchorItem>;
  ownsLabel: string;
  boundaryLabel: string;
}) {
  const isZh = locale === 'zh';
  const ui = MIND_COPY[locale];

  const [activePillar, setActivePillar] = useState<MindPillarId>('context');
  const [contextSurfaceIdx, setContextSurfaceIdx] = useState<0 | 1 | 2>(1);
  const [projectionModeIdx, setProjectionModeIdx] = useState<0 | 1 | 2 | 3>(1);
  const [memoryRefined, setMemoryRefined] = useState(false);
  const [memoryForgotten, setMemoryForgotten] = useState(false);
  const [delegationTier, setDelegationTier] = useState<0 | 1 | 2>(0);
  const [utopiaSocialOn, setUtopiaSocialOn] = useState(true);
  const [utopiaQuietHoursOn, setUtopiaQuietHoursOn] = useState(true);

  const currentPillar = ui.pillars.find((item) => item.id === activePillar) ?? ui.pillars[0]!;

  const mindTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const handlePillarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = ui.pillars.findIndex((p) => p.id === activePillar);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIdx = (idx + 1) % ui.pillars.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIdx = (idx - 1 + ui.pillars.length) % ui.pillars.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = ui.pillars.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const target = ui.pillars[nextIdx];
      if (target) {
        setActivePillar(target.id);
        mindTabRefs.current[nextIdx]?.focus();
      }
    }
  };

  return (
    <div className="platform-domains-interactive">
      {/* Main Interactive Showcase: Left 5-Pillar Rail + Right Un-Nested Editorial Canvas */}
      <div
        className="platform-domain-sim-panel platform-mind-workbench"
        role="region"
        aria-label={ui.workbenchAria}
      >
        <aside className="platform-mind-rail">
          <span className="platform-mind-rail-label">{ui.railHeading}</span>
          <div
            className="platform-mind-tabs"
            role="tablist"
            aria-label={ui.pillarsAria}
            onKeyDown={handlePillarKeyDown}
          >
            {ui.pillars.map((pillar, idx) => {
              const Icon = PILLAR_ICONS[pillar.id];
              const isSelected = pillar.id === activePillar;
              return (
                <button
                  key={pillar.id}
                  ref={(el) => {
                    mindTabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  tabIndex={isSelected ? 0 : -1}
                  id={`mind-tab-${pillar.id}`}
                  data-mind-pillar={pillar.id}
                  aria-selected={isSelected}
                  aria-controls={`mind-panel-${pillar.id}`}
                  className={`platform-mind-tab${isSelected ? ' is-active' : ''}`}
                  onClick={() => setActivePillar(pillar.id)}
                >
                  <span className="platform-mind-tab-icon" aria-hidden="true">
                    <Icon size={17} />
                  </span>
                  <span className="platform-mind-tab-copy">
                    <span className="platform-mind-tab-meta">
                      <code>{pillar.num}</code>
                      <strong>{pillar.tabTitle}</strong>
                    </span>
                    <small>{pillar.tabSub}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <div
          className="platform-mind-canvas"
          role="tabpanel"
          id={`mind-panel-${currentPillar.id}`}
          aria-labelledby={`mind-tab-${currentPillar.id}`}
        >
          {/* 1. Crisp Editorial Header */}
          <header className="platform-mind-head">
            <div className="platform-mind-head-row">
              <h3>{currentPillar.headline}</h3>
              <span className="platform-mind-domain-tags" aria-label={isZh ? '对应底层域' : 'Backing domains'}>
                {currentPillar.activeDomains.map((domainId) => (
                  <strong key={domainId}>{DOMAIN_SHORT_NAMES[domainId]}</strong>
                ))}
              </span>
            </div>
            <p>{currentPillar.premise}</p>
          </header>

          {/* 2. Flat, Single-Level Visual Stage (Zero Box-in-Box Nesting) */}
          <div className="platform-mind-stage" data-active-pillar={activePillar}>
            {activePillar === 'context' && (() => {
              const surfaces = isZh
                ? [
                    {
                      num: '17',
                      name: 'Nimi Home 文字',
                      speaker: '你 · 桌面端',
                      quote: '“周末想去景德镇看老柴窑，顺便拍一组青白釉色卡。”',
                      status: '保存在本机主对话 · 关联既往色彩笔记',
                    },
                    {
                      num: '18',
                      name: '织羽 · 语音房',
                      speaker: '禾罐 · 切窗续聊',
                      quote: '“柴窑开窑那天光线偏暖，要把你上周记的灰调基准卡也装进包里吗？”',
                      status: '回到同一段对话，无需复制聊天记录',
                    },
                    {
                      num: '19',
                      name: '手机或网页端',
                      speaker: '禾罐 · 出门直连',
                      quote: '“已经按你习惯的三点式，列好了周六出发前的器材核对单。”',
                      status: '直连家中主电脑，不经过第三方中转',
                    },
                  ]
                : [
                    {
                      num: '17',
                      name: 'Nimi Home Chat',
                      speaker: 'You · Desktop',
                      quote: '“Heading to Jingdezhen this weekend to photograph wood-fired glaze samples.”',
                      status: 'Saved to your local conversation · Linked to color notes',
                    },
                    {
                      num: '18',
                      name: 'Zhiyu Voice',
                      speaker: 'Heguan · Seamless switch',
                      quote: '“Kiln light runs warm—should we pack the neutral grey card you noted last week?”',
                      status: 'Open the same conversation without copying messages',
                    },
                    {
                      num: '19',
                      name: 'Web or Mobile',
                      speaker: 'Heguan · Direct link',
                      quote: '“Drafted your Saturday packing checklist in the 3-bullet format you prefer.”',
                      status: 'Direct connection to your primary PC with no third-party relay',
                    },
                  ];

              return (
                <div className="platform-mind-scene">
                  <div className="platform-mind-segment" role="group" aria-label={isZh ? '切换沟通窗口' : 'Switch active window'}>
                    {surfaces.map((surf, idx) => (
                      <button
                        key={surf.name}
                        type="button"
                        aria-pressed={contextSurfaceIdx === idx}
                        className={contextSurfaceIdx === idx ? 'is-active' : undefined}
                        onClick={() => setContextSurfaceIdx(idx as 0 | 1 | 2)}
                      >
                        {surf.name}
                      </button>
                    ))}
                  </div>

                  <div className="platform-mind-frame platform-mind-thread">
                    {surfaces.map((surf, idx) => {
                      const isActive = contextSurfaceIdx === idx;
                      return (
                        <button
                          key={surf.num}
                          type="button"
                          className={`platform-mind-thread-row${isActive ? ' is-active' : ''}`}
                          onClick={() => setContextSurfaceIdx(idx as 0 | 1 | 2)}
                        >
                          <span className="platform-mind-thread-rail" aria-hidden="true">
                            <span className="platform-mind-thread-node">{surf.num}</span>
                          </span>
                          <span className="platform-mind-thread-body">
                            <span className="platform-mind-thread-meta">
                              <strong>{surf.name}</strong>
                              <small>{surf.speaker}</small>
                            </span>
                            <span className="platform-mind-thread-quote">{surf.quote}</span>
                            {isActive && (
                              <span className="platform-mind-thread-status">
                                <Check size={13} aria-hidden="true" />
                                <span>{surf.status}</span>
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {activePillar === 'projection' && (() => {
              const modes = isZh
                ? [
                    {
                      label: 'Home 对话',
                      viewBadge: '结构化图文与记忆视图',
                      renderTitle: '清晰查看完整对话、记忆出处与伙伴状态',
                      renderDetail: '按当前会话状态更新界面，关闭窗口不影响后台任务。',
                    },
                    {
                      label: '织羽语音',
                      viewBadge: '全双工语音 · 随时插话',
                      renderTitle: '专属音色实时回应，中途插话即刻收声倾听',
                      renderDetail: '实时语音流与文字记录分开处理，低延迟且保持对话整洁。',
                    },
                    {
                      label: '2D/3D 化身',
                      viewBadge: '神态、姿态与口型同步',
                      renderTitle: '随语境实时驱动神态、视线与呼吸动作',
                      renderDetail: '角色根据表情和语音时序做出反应，无需接触模型密钥。',
                    },
                    {
                      label: '工具侧栏',
                      viewBadge: '仅限当前任务',
                      renderTitle: '带着熟悉语气陪你改分镜、理笔记、审稿件',
                      renderDetail: '仅访问当前任务所需信息，与私聊及海岛日常保持隔离。',
                    },
                  ]
                : [
                    {
                      label: 'Home Desk',
                      viewBadge: 'Structured Chat & Memory View',
                      renderTitle: 'Inspect full threads, source tags and live status',
                      renderDetail: 'Updates from the current session; closing the window does not stop background work.',
                    },
                    {
                      label: 'Zhiyu Voice',
                      viewBadge: 'Full-Duplex Voice · Barge-In',
                      renderTitle: 'Speaks in a custom voice and yields when you interrupt',
                      renderDetail: 'Live audio streams stay separate from saved transcripts for low latency.',
                    },
                    {
                      label: '2D/3D Avatar',
                      viewBadge: 'Expression, Posture & Lip-Sync',
                      renderTitle: 'Maps mood, gaze and speech timing onto your desktop',
                      renderDetail: 'The renderer uses expression and timing signals without receiving model keys.',
                    },
                    {
                      label: 'Tool Sidekick',
                      viewBadge: 'Current Task Only',
                      renderTitle: 'Helps refine storyboards or notes in character inside apps',
                      renderDetail: 'Receives only what the current task needs while private chats stay separate.',
                    },
                  ];
              const activeMode = modes[projectionModeIdx]!;

              return (
                <div className="platform-mind-scene">
                  <div className="platform-mind-frame">
                    <div className="platform-mind-frame-head platform-mind-core-bar">
                      <div className="platform-mind-avatar-row">
                        <img src="/demo/explore/emberware-court-character-0.png" alt="" width={36} height={36} />
                        <div>
                          <strong>{isZh ? '禾罐 · 本机伙伴' : 'Heguan · Local Companion'}</strong>
                          <small>{isZh ? '声音、设定与记忆保存在本机' : 'Voice, profile & memory stay on your PC'}</small>
                        </div>
                      </div>
                      <span className="platform-mind-live-tag">
                        <i aria-hidden="true" />
                        <span>{isZh ? '仅限已授权范围' : 'Scoped access only'}</span>
                      </span>
                    </div>

                    <div className="platform-mind-projection-body">
                      <div className="platform-mind-segment" role="group" aria-label={isZh ? '切换展示方式' : 'Switch companion view'}>
                        {modes.map((m, idx) => (
                          <button
                            key={m.label}
                            type="button"
                            aria-pressed={projectionModeIdx === idx}
                            className={projectionModeIdx === idx ? 'is-active' : undefined}
                            onClick={() => setProjectionModeIdx(idx as 0 | 1 | 2 | 3)}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>

                      <div className="platform-mind-lens-detail">
                        <span className="platform-mind-lens-badge">{activeMode.viewBadge}</span>
                        <strong>{activeMode.renderTitle}</strong>
                        <p>{activeMode.renderDetail}</p>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {activePillar === 'memory' && (
              <div className="platform-mind-scene">
                <div className="platform-mind-frame">
                  <div className="platform-mind-frame-head">
                    <span className="platform-mind-frame-title">
                      <Lock size={13} aria-hidden="true" />
                      <span>{isZh ? '禾罐 · 本机记忆演示' : 'Heguan · Local memory demo'}</span>
                    </span>
                    <span className={`platform-mind-status-chip${memoryForgotten ? ' is-active' : ''}`}>
                      <ShieldCheck size={13} aria-hidden="true" />
                      <span>
                        {memoryForgotten
                          ? (isZh ? '已移除示例记忆' : 'Sample removed')
                          : (isZh ? '仅使用示例数据' : 'Sample data only')}
                      </span>
                    </span>
                  </div>

                  <div className="platform-mind-ledger">
                    <div className={`platform-mind-ledger-row${memoryRefined ? ' is-updated' : ''}`}>
                      <div className="platform-mind-ledger-body">
                        <p>
                          {memoryRefined
                            ? (isZh ? '习惯晨间八点审阅方案，偏好先看三行结论与对比表。' : 'Prefers reviewing drafts at 8 AM with a 3-line summary and comparison table.')
                            : (isZh ? '习惯晚间九点审阅方案，偏好先列三条短提纲。' : 'Prefers reviewing drafts at 9 PM with three short bullet points.')}
                        </p>
                        <small>
                          {memoryRefined
                            ? (isZh ? '已更新 · 原对话出处完整保留' : 'Updated · Original conversation source preserved')
                            : (isZh ? '出处：上周三 21:14 方案讨论' : 'Source: Last Wed 9:14 PM draft review')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="platform-mind-action-btn"
                        onClick={() => setMemoryRefined((prev) => !prev)}
                      >
                        <Pencil size={13} aria-hidden="true" />
                        <span>{memoryRefined ? (isZh ? '还原' : 'Reset') : (isZh ? '顺手纠偏' : 'Refine')}</span>
                      </button>
                    </div>

                    <div className={`platform-mind-ledger-row${memoryForgotten ? ' is-forgotten' : ''}`}>
                      <div className="platform-mind-ledger-body">
                        <p>
                          {memoryForgotten
                            ? (isZh ? '这条记忆已删除，重建索引时也不会恢复。' : 'Deleted permanently—won’t come back on re-index.')
                            : (isZh ? '下周二下午计划去城西拜访老陶艺工坊。' : 'Planning to visit the west-side ceramics workshop next Tuesday.')}
                        </p>
                        <small>
                          {memoryForgotten
                            ? (isZh ? '全文与向量检索索引已同步移除' : 'Removed from full-text and vector search indexes')
                            : (isZh ? '出处：前天 16:40 织羽闲聊 · 仅限当前伙伴可见' : 'Source: Two days ago in Zhiyu · Private to this companion')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className={`platform-mind-action-btn${memoryForgotten ? '' : ' is-danger'}`}
                        onClick={() => setMemoryForgotten((prev) => !prev)}
                      >
                        {memoryForgotten ? <RotateCcw size={13} aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}
                        <span>{memoryForgotten ? (isZh ? '恢复演示' : 'Reset demo') : (isZh ? '彻底遗忘' : 'Forget')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activePillar === 'delegation' && (() => {
              const tiers = isZh
                ? [
                    {
                      tab: '应用内协作',
                      caller: '进入 Storybook / ParentOS 协助创作',
                      gateBadge: '最小权限 · 隔离私聊',
                      allowLine: '沿用熟悉语气协助整理笔记、审阅稿件或完善分镜。',
                      guardLine: '无法读取 Home 与织羽的私人聊天及海岛日常。',
                      tone: 'safe' as const,
                    },
                    {
                      tab: '外部只读检索',
                      caller: '调用 MCP 外部文档或知识工具',
                      gateBadge: '只读摘要 · 输出筛查',
                      allowLine: '按需提供已授权的记忆片段，完整记忆库留在本机。',
                      guardLine: '外部返回内容先经过隔离检查，再进入上下文。',
                      tone: 'firewall' as const,
                    },
                    {
                      tab: '外部发送或修改',
                      caller: '请求向外部发送消息或修改资源',
                      gateBadge: '需本人确认',
                      allowLine: '涉及外部发送或修改时先暂停，并展示影响范围。',
                      guardLine: '审阅待批准的操作，决定允许还是拒绝。',
                      tone: 'approval' as const,
                    },
                  ]
                : [
                    {
                      tab: 'In-App Help',
                      caller: 'Assisting inside Storybook / ParentOS',
                      gateBadge: 'Least Privilege · Isolated',
                      allowLine: 'Helps draft, organize and refine work in a familiar voice.',
                      guardLine: 'Cannot read private Home/Zhiyu chats or Utopia daily life.',
                      tone: 'safe' as const,
                    },
                    {
                      tab: 'External Read / MCP',
                      caller: 'Querying an external MCP knowledge source',
                      gateBadge: 'Scoped Summary · Output Screening',
                      allowLine: 'Sends only a bounded task summary; full memory stays on your PC.',
                      guardLine: 'Screens returned tool output in isolation before it enters context.',
                      tone: 'firewall' as const,
                    },
                    {
                      tab: 'External Mutation',
                      caller: 'Requesting an outbound message or change',
                      gateBadge: 'Paused · Your Approval',
                      allowLine: 'Pauses outbound side effects upfront and previews the scope.',
                      guardLine: 'Review a pending action before you approve or decline it.',
                      tone: 'approval' as const,
                    },
                  ];
              const cur = tiers[delegationTier]!;

              return (
                <div className="platform-mind-scene">
                  <div className="platform-mind-segment" role="group" aria-label={isZh ? '切换放权场景' : 'Switch delegation scenario'}>
                    {tiers.map((t, idx) => (
                      <button
                        key={t.tab}
                        type="button"
                        aria-pressed={delegationTier === idx}
                        className={delegationTier === idx ? 'is-active' : undefined}
                        onClick={() => setDelegationTier(idx as 0 | 1 | 2)}
                      >
                        {t.tab}
                      </button>
                    ))}
                  </div>

                  <div className="platform-mind-frame">
                    <div className="platform-mind-frame-head">
                      <span className="platform-mind-frame-title">{cur.caller}</span>
                      <span className={`platform-mind-gate-badge is-${cur.tone}`}>{cur.gateBadge}</span>
                    </div>

                    <div className="platform-mind-gate-split">
                      <div className="platform-mind-gate-col is-allow">
                        <span className="platform-mind-gate-col-label">
                          <Check size={13} aria-hidden="true" />
                          <strong>{isZh ? '允许执行' : 'Allowed'}</strong>
                        </span>
                        <p>{cur.allowLine}</p>
                      </div>
                      <div className="platform-mind-gate-col is-guard">
                        <span className="platform-mind-gate-col-label">
                          <Lock size={13} aria-hidden="true" />
                          <strong>{isZh ? '访问边界' : 'Boundary'}</strong>
                        </span>
                        <p>{cur.guardLine}</p>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {activePillar === 'utopia' && (
              <div className="platform-mind-scene">
                <div className="platform-mind-controls-bar">
                  <div className="platform-mind-segment" role="group" aria-label={isZh ? '切换海岛模式' : 'Switch island mode'}>
                    <button
                      type="button"
                      aria-pressed={utopiaSocialOn}
                      className={utopiaSocialOn ? 'is-active' : undefined}
                      onClick={() => setUtopiaSocialOn(true)}
                    >
                      <Users size={13} aria-hidden="true" />
                      <span>{isZh ? '海岛社交' : 'Island Hangouts'}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={!utopiaSocialOn}
                      className={!utopiaSocialOn ? 'is-active' : undefined}
                      onClick={() => setUtopiaSocialOn(false)}
                    >
                      <DoorClosed size={13} aria-hidden="true" />
                      <span>{isZh ? '独处模式' : 'Solitude Mode'}</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={utopiaQuietHoursOn}
                    className={`platform-mind-quiet-toggle${utopiaQuietHoursOn ? ' is-on' : ''}`}
                    onClick={() => setUtopiaQuietHoursOn((prev) => !prev)}
                  >
                    <BellOff size={13} aria-hidden="true" />
                    <span>
                      {utopiaQuietHoursOn
                        ? (isZh ? '23:00–08:00 免打扰' : 'Quiet Hours: 23:00–08:00')
                        : (isZh ? '免打扰：已关闭' : 'Quiet Hours: Off')}
                    </span>
                  </button>
                </div>

                <div className="platform-mind-frame">
                  <div className={`platform-mind-habitat${utopiaSocialOn ? ' is-social' : ' is-solitude'}`}>
                    <div className="platform-mind-resident">
                      <img src="/demo/explore/emberware-court-character-0.png" alt="" width={42} height={42} />
                      <div className="platform-mind-resident-meta">
                        <div className="platform-mind-resident-top">
                          <strong>{isZh ? '禾罐' : 'Heguan'}</strong>
                          <span>{utopiaSocialOn ? (isZh ? '河口茶摊' : 'Tea Stall') : (isZh ? '私人木屋' : 'Cabin')}</span>
                        </div>
                        <small>
                          {utopiaSocialOn
                            ? (isZh ? '应约品茶闲谈' : 'Sharing tea together')
                            : (isZh ? '安静整理矿彩标本' : 'Sorting mineral pigments')}
                        </small>
                      </div>
                    </div>

                    <div className="platform-mind-habitat-link" aria-hidden="true">
                      <span className="platform-mind-link-line" />
                      <span className="platform-mind-link-pill">
                        {utopiaSocialOn
                          ? (isZh ? '限时偶遇' : 'Shared Visit')
                          : (isZh ? '各自独处' : 'Solo Rest')}
                      </span>
                      <span className="platform-mind-link-line" />
                    </div>

                    <div className="platform-mind-resident">
                      <img src="/demo/explore/meridian-archipelago-character-0.png" alt="" width={42} height={42} />
                      <div className="platform-mind-resident-meta">
                        <div className="platform-mind-resident-top">
                          <strong>{isZh ? '柳问荇' : 'Liu Wenxing'}</strong>
                          <span>{utopiaSocialOn ? (isZh ? '河口茶摊' : 'Tea Stall') : (isZh ? '私人书斋' : 'Study')}</span>
                        </div>
                        <small>
                          {utopiaSocialOn
                            ? (isZh ? '发起结伴邀约' : 'Sent a tea invite')
                            : (isZh ? '翻阅潮汐旧志' : 'Reading tide logs')}
                        </small>
                      </div>
                    </div>
                  </div>

                  <div className="platform-mind-frame-foot">
                    <Lock size={13} aria-hidden="true" />
                    <span>
                      {utopiaSocialOn
                        ? (isZh
                            ? '伙伴可以拥有共同的海岛经历，各自与你的私聊仍然分开。'
                            : 'Companions share island moments while your private chats stay separate.')
                        : (isZh
                            ? '已暂停公共偶遇与未开始邀约，与你的前台对话不受影响。'
                            : 'Public encounters paused while your foreground chats continue normally.')}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 3. Quiet Two-Column Availability & Horizon Footer */}
          <footer className="platform-mind-horizons">
            <div className="platform-mind-horizon-cell is-today">
              <span className="platform-mind-horizon-label">
                <i aria-hidden="true" />
                <strong>{ui.todayLabel}</strong>
              </span>
              <p>{currentPillar.todayPath}</p>
            </div>

            <div className="platform-mind-horizon-cell is-future">
              <span className="platform-mind-horizon-label">
                <i aria-hidden="true" />
                <strong>{ui.horizonLabel}</strong>
              </span>
              <p>{currentPillar.futureHorizon}</p>
            </div>
          </footer>
        </div>
      </div>

      {/* Synchronized 3-Domain Foundation Dock */}
      <div className="platform-mind-foundation">
        <div className="platform-mind-foundation-head">
          <h4>{ui.foundationHeading}</h4>
          <span>{ui.foundationHint}</span>
        </div>

        <div className="platform-mind-domain-dock">
          {domains.map((domain) => {
            const Icon = DOMAIN_ICONS[domain.id];
            const isHighlighted = currentPillar.activeDomains.includes(domain.id);
            const { name, role } = splitDomainTitle(domain.title);
            const targetPillar = PRIMARY_PILLAR_FOR_DOMAIN[domain.id];

            return (
              <article
                key={domain.id}
                className={`platform-mind-dock-card${isHighlighted ? ' is-highlighted' : ''}`}
                data-domain={domain.id}
                role="button"
                aria-pressed={isHighlighted}
                tabIndex={0}
                onClick={() => setActivePillar(targetPillar)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setActivePillar(targetPillar);
                  }
                }}
              >
                <div className="platform-mind-dock-head">
                  <div className="platform-mind-dock-title">
                    <span className="platform-mind-dock-icon" aria-hidden="true">
                      <Icon size={18} />
                    </span>
                    <div>
                      <strong>{name}</strong>
                      {role ? <small>{role}</small> : null}
                    </div>
                  </div>
                  <span className={`platform-mind-dock-badge${isHighlighted ? ' is-active' : ''}`}>
                    {isHighlighted ? ui.domainActiveBadge : domain.badge}
                  </span>
                </div>

                <p className="platform-mind-dock-owns">{domain.owns}</p>

                <p className="platform-mind-dock-boundary">
                  <Lock size={14} aria-hidden="true" />
                  <span>
                    <strong>{boundaryLabel}{isZh ? '：' : ': '}</strong>
                    {domain.boundary}
                  </span>
                </p>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
