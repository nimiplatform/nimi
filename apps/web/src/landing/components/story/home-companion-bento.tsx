import { useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  DoorClosed,
  Lock,
  MapPin,
  Moon,
  Pause,
  Pencil,
  RotateCcw,
  Trash2,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type { LandingLocale } from '../../i18n/locale.js';
import { useVoiceSample } from './use-voice-sample.js';

export function HomeCompanionBento({ locale }: { locale: LandingLocale }) {
  const [proactiveOn, setProactiveOn] = useState(false);
  const [solitudeOn, setSolitudeOn] = useState(false);
  const [refinedTeaNote, setRefinedTeaNote] = useState(false);
  const [forgotPigmentNote, setForgotPigmentNote] = useState(false);
  const voice = useVoiceSample();

  const voiceClipUrl = '/demo/explore/luomi-voice.mp3';
  const isPlaying = voice.playingUrl === voiceClipUrl;

  const isZh = locale === 'zh';

  return (
    <section id="local-agent" className="public-page-section" aria-labelledby="local-agent-heading">
      <div className="story-container">
        <header className="story-heading public-section-heading-wide">
          <span className="story-eyebrow">
            {isZh ? '住进电脑里的日常伙伴' : 'Companions on Your Computer'}
          </span>
          <h2 id="local-agent-heading">
            {isZh ? '有自己的安静日常，也把分寸交给你' : 'A quiet daily life of their own, with boundaries you set'}
          </h2>
          <p>
            {isZh
              ? '试试下面的问候设置和记忆管理。演示只使用示例数据，不会更改你电脑上的伙伴或聊天记录。'
              : 'Try the greeting and memory controls below. This demo uses sample data and leaves your companions and chats on your PC unchanged.'}
          </p>
        </header>

        <div className="home-bento-grid">
          {/* Card 1: Interactive Utopia & Quiet-Hours Controls */}
          <article className="public-domain-card home-bento-card" data-agent-mechanism="utopia">
            <div className="home-bento-card-head">
              <span className="public-domain-badge">
                {isZh ? 'Utopia 预览 · 免打扰开关' : 'Utopia preview · Quiet controls'}
              </span>
              <h3>{isZh ? '闲时各自安居，默认不主动打扰' : 'Lives quietly when you are busy'}</h3>
              <p className="public-domain-summary">
                {isZh
                  ? '在独立应用 Utopia 的海岛预览里，伙伴有自己的小屋和散步去处。主动问候默认关闭。'
                  : 'Explore private quarters and shared spaces in this preview of the independent Utopia app. Companion outreach is off by default.'}
              </p>
            </div>

            <div className="home-bento-utopia-widget">
              <div className="home-bento-utopia-scene">
                <img src="/demo/explore/meridian-archipelago-cover.webp" alt="" decoding="async" />
                <div className="home-bento-utopia-pills">
                  <span>
                    <MapPin size={12} aria-hidden="true" />
                    {solitudeOn
                      ? (isZh ? '独处模式 · 各自在小屋休息' : 'Solitude · Resting in private quarters')
                      : (isZh ? '海岛水岸 · 伙伴偶遇喝茶中' : 'Estuary Tea Stall · Hanging out')}
                  </span>
                  <span>
                    <Moon size={12} aria-hidden="true" />
                    {isZh ? '23:00–08:00 免打扰' : '11 PM–8 AM Quiet'}
                  </span>
                </div>
              </div>

              <div className="home-bento-toggles">
                <div className="home-bento-toggle-row">
                  <div>
                    <strong>
                      {proactiveOn
                        ? (isZh ? '白天空闲时最多轻声问候 1 次' : 'At most 1 gentle daytime check-in')
                        : (isZh ? '默认关闭主动问候' : 'Quiet by default: outreach off')}
                    </strong>
                    <small>{isZh ? '未读时不追问，夜间自动静默' : 'No follow-up nagging · Auto night silence'}</small>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={isZh ? '主动问候' : 'Proactive greetings'}
                    aria-checked={proactiveOn}
                    className={`story-pill-switch${proactiveOn ? ' is-on' : ''}`}
                    onClick={() => setProactiveOn((prev) => !prev)}
                  >
                    {proactiveOn ? <Bell size={13} aria-hidden="true" /> : <BellOff size={13} aria-hidden="true" />}
                    <span>{proactiveOn ? (isZh ? '已开启' : 'On') : (isZh ? '默认关闭' : 'Default Off')}</span>
                  </button>
                </div>

                <div className="home-bento-toggle-row">
                  <div>
                    <strong>
                      {solitudeOn
                        ? (isZh ? '独处开启：不与其他伙伴串门' : 'Solitude on: stays in private room')
                        : (isZh ? '允许同账号伙伴在茶摊偶遇' : 'Companions can meet in shared spots')}
                    </strong>
                    <small>{isZh ? '随时切换社交或安静独处状态' : 'Switch between co-presence and solitude'}</small>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label={isZh ? '独处模式' : 'Solitude mode'}
                    aria-checked={solitudeOn}
                    className={`story-pill-switch${solitudeOn ? ' is-on' : ''}`}
                    onClick={() => setSolitudeOn((prev) => !prev)}
                  >
                    {solitudeOn ? <DoorClosed size={13} aria-hidden="true" /> : <Users size={13} aria-hidden="true" />}
                    <span>{solitudeOn ? (isZh ? '独处中' : 'Solitude') : (isZh ? '可偶遇' : 'Shared')}</span>
                  </button>
                </div>
              </div>
            </div>
          </article>

          {/* Card 2: Interactive Memory Drawer */}
          <article className="public-domain-card home-bento-card" data-agent-mechanism="memory">
            <div className="home-bento-card-head">
              <span className="public-domain-badge">
                {isZh ? '本机记忆演示' : 'Local memory demo'}
              </span>
              <h3>{isZh ? '查看、更正或删除记忆' : 'Review, correct or delete a memory'}</h3>
              <p className="public-domain-summary">
                {isZh
                  ? '查看伙伴记住的细节和来源。更正或删除长期记忆会保留原对话。'
                  : 'See what your companion remembers and where it came from. Correcting or deleting a long-term memory leaves the original chat intact.'}
              </p>
            </div>

            <div className="home-bento-memory-drawer">
              <div className="home-bento-memory-item">
                <div className="home-bento-memory-text">
                  <p>
                    {refinedTeaNote
                      ? (isZh ? '晚上九点后喜欢安静写字，习惯泡一杯温麦茶。' : 'Likes quiet writing after 9 PM with warm roasted barley tea.')
                      : (isZh ? '晚上八点后喜欢安静写字，习惯喝一杯热茶。' : 'Likes quiet writing after 8 PM with a cup of hot tea.')}
                  </p>
                  <small>{isZh ? '来自：昨晚 21:15 的聊天 · 已存在本机' : 'From last night’s chat · Stored locally'}</small>
                </div>
                <button
                  type="button"
                  className="home-bento-mini-btn"
                  onClick={() => setRefinedTeaNote((prev) => !prev)}
                >
                  <Pencil size={12} aria-hidden="true" />
                  <span>{refinedTeaNote ? (isZh ? '还原' : 'Reset') : (isZh ? '更正' : 'Correct')}</span>
                </button>
              </div>

              <div className={`home-bento-memory-item${forgotPigmentNote ? ' is-forgotten' : ''}`}>
                <div className="home-bento-memory-text">
                  <p>
                    {forgotPigmentNote
                      ? (isZh ? '已移除这条示例记忆。' : 'Sample memory removed.')
                      : (isZh ? '周末打算整理砖画里的矿彩烟痕笔记。' : 'Planning to organize mineral-pigment notes this weekend.')}
                  </p>
                  <small>
                    {forgotPigmentNote
                      ? (isZh ? '原对话仍然保留' : 'Original chat retained')
                      : (isZh ? '来自：前天下午的对话' : 'From two days ago')}
                  </small>
                </div>
                <button
                  type="button"
                  className="home-bento-mini-btn"
                  onClick={() => setForgotPigmentNote((prev) => !prev)}
                >
                  {forgotPigmentNote ? <RotateCcw size={12} aria-hidden="true" /> : <Trash2 size={12} aria-hidden="true" />}
                  <span>{forgotPigmentNote ? (isZh ? '重置演示' : 'Reset demo') : (isZh ? '忘掉这条' : 'Forget')}</span>
                </button>
              </div>

              <div className="home-bento-memory-item is-static">
                <div className="home-bento-memory-text">
                  <p>{isZh ? '写方案习惯先列三条短提纲，不喜欢冗长铺垫。' : 'Prefers starting drafts with three crisp bullet points.'}</p>
                  <small>{isZh ? '来自：上周三的工作讨论 · 随时可改' : 'From last Wednesday’s chat · Editable anytime'}</small>
                </div>
                <span className="home-bento-local-tag">
                  <Check size={12} aria-hidden="true" />
                  <span>{isZh ? '本机保存' : 'Local'}</span>
                </span>
              </div>
            </div>
          </article>

          {/* Card 3: Full-width Voice Embodiment & Chat-vs-Work Split */}
          <article className="public-domain-card home-bento-card home-bento-card--wide" data-agent-mechanism="continuity">
            <div className="home-bento-wide-grid">
              <div className="home-bento-voice-pane">
                <span className="public-domain-badge">
                  {isZh ? '专属声音与形象 · 随时去留' : 'Voice, Avatar & Clean Exit'}
                </span>
                <h3>{isZh ? '同一位伙伴，统一的声音、形象与去留控制' : 'One voice and identity across apps'}</h3>
                <p className="public-domain-summary">
                  {isZh
                    ? '可搭配专属音色与 Live2D 或 3D 桌面形象。你也可以在伙伴设置里关闭记忆，或清空这位伙伴的长期记忆。'
                    : 'Choose a voice and a Live2D or 3D desktop avatar. In companion settings, you can turn off memory or clear this companion’s long-term memories.'}
                </p>

                <div className="home-bento-voice-box">
                  <img src="/demo/explore/meridian-archipelago-character-1.png" alt="" width={44} height={44} />
                  <div>
                    <strong>{isZh ? '罗弥 · 澄汊河城匠人' : 'Luo Mi · Clearfork Builder'}</strong>
                    <small>{isZh ? '“拿上铜锥和引信，两个时辰内准给它重新续上！”' : '“Grab the copper awl—we’ll have the line running within four hours!”'}</small>
                  </div>
                  <button
                    type="button"
                    aria-pressed={isPlaying}
                    className={`story-voice-play-btn${isPlaying ? ' is-playing' : ''}`}
                    onClick={() => voice.toggle(voiceClipUrl)}
                  >
                    {isPlaying ? <Pause size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
                    <span>{isPlaying ? (isZh ? '暂停' : 'Pause') : (isZh ? '听听声音' : 'Listen')}</span>
                  </button>
                </div>
                {voice.failedUrl === voiceClipUrl ? (
                  <p className="story-voice-error" role="alert">
                    {isZh ? '语音片段暂时无法播放，请重试。' : 'Voice sample could not be played. Please try again.'}
                  </p>
                ) : null}
              </div>

              <div className="home-bento-split-pane">
                <div className="home-bento-lane">
                  <div className="home-bento-lane-top">
                    <img src="/logo.svg" alt="" width={24} height={24} />
                    <img src="/demo/zhiyu-icon.png" alt="" width={24} height={24} />
                    <strong>{isZh ? 'Home 与织羽对话预览' : 'Home and Zhiyu chat preview'}</strong>
                  </div>
                  <ul>
                    <li><Check size={14} aria-hidden="true" /><span>{isZh ? '延续同一条长久对话与共同回忆' : 'Continues one shared conversation and memory'}</span></li>
                    <li><Check size={14} aria-hidden="true" /><span>{isZh ? '外部应用无法读取原始角色设定' : 'External apps cannot read raw character settings'}</span></li>
                  </ul>
                </div>

                <div className="home-bento-lock-pill">
                  <Lock size={13} aria-hidden="true" />
                  <span>{isZh ? '私聊严格隔离' : 'Private chats isolated'}</span>
                </div>

                <div className="home-bento-lane is-tool">
                  <div className="home-bento-lane-top">
                    <img src="/demo/parentos-icon.png" alt="" width={24} height={24} />
                    <img src="/demo/storybook-icon.png" alt="" width={24} height={24} />
                    <strong>{isZh ? '在工具应用中协助任务' : 'In utility apps'}</strong>
                  </div>
                  <ul>
                    <li><Check size={14} aria-hidden="true" /><span>{isZh ? '保留熟悉的性格语气帮你处理眼前任务' : 'Helps with the task at hand in character'}</span></li>
                    <li className="is-blocked"><X size={14} aria-hidden="true" /><span>{isZh ? '不读取私人聊天记录与海岛日常' : 'Does not read private chats or Utopia life'}</span></li>
                  </ul>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
