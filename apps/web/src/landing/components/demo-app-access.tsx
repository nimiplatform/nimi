import {
  Activity, Bell, Bot, Briefcase, Compass, Database, Heart, Info, MapPin, MessageSquare,
  Monitor, Plug, Radio, Share2, SlidersHorizontal, Sparkles, type LucideIcon,
} from 'lucide-react';
import { InlineAlert } from '@nimiplatform/kit/ui';
import type { HeroDemoAppItem } from '../content/landing-content.js';

type AccessDomain = HeroDemoAppItem['access'][number];
type AccessInfo = {
  icon: LucideIcon;
  zh: [title: string, description: string];
  en: [title: string, description: string];
};

const accessInfo: Record<AccessDomain, AccessInfo> = {
  'runtime.consume': {
    icon: Sparkles,
    zh: ['AI 运行时', '通过 Nimi 调用应用所需的 AI 能力。'],
    en: ['AI runtime', 'Use AI capabilities through Nimi.'],
  },
  'app.activity': {
    icon: Bell,
    zh: ['应用动态与提醒', '向 Nimi Home 发送应用状态、待办和提醒。'],
    en: ['App activity & reminders', 'Send status updates, pending tasks and reminders to Nimi Home.'],
  },
  'agent.local': {
    icon: Bot,
    zh: ['本地 Agent', '使用 Nimi 提供的本地伙伴能力。'],
    en: ['Local agents', 'Use local agent capabilities provided by Nimi.'],
  },
  'agent.embodiment': {
    icon: Monitor,
    zh: ['展示指定伙伴', '读取你选定的伙伴作品、展示信号和获准的播报音频。'],
    en: ['Display a selected partner', 'Read the chosen work, presentation signals and authorized speech for the selected partner.'],
  },
  'agent.companion': {
    icon: Heart,
    zh: ['伙伴陪伴会话', '与本地伙伴对话，接续已有的陪伴会话。'],
    en: ['Companion conversations', 'Start or continue conversations with local partners.'],
  },
  'agent.acquire': {
    icon: Bot,
    zh: ['发现角色和建立伙伴', '浏览公开角色，添加或选择已有伙伴。'],
    en: ['Discover characters and add partners', 'Browse public characters and add or select partners.'],
  },
  'agent.configure': {
    icon: SlidersHorizontal,
    zh: ['Agent 配置', '调整 Nimi 支持的伙伴设置。'],
    en: ['Agent configuration', 'Adjust partner settings supported by Nimi.'],
  },
  'agent.session.manage': {
    icon: MessageSquare,
    zh: ['管理伙伴会话与定时任务', '管理本地伙伴会话，以及委托范围内的提醒和计划任务。'],
    en: ['Manage partner sessions & schedules', 'Manage local partner sessions, delegated reminders and scheduled tasks.'],
  },
  'agent.body.pc': {
    icon: Monitor,
    zh: ['电脑操作能力', '获得独占控制权后，通过 Nimi 在本机执行受控操作。'],
    en: ['Computer control actions', 'Perform controlled actions on this computer while holding exclusive access through Nimi.'],
  },
  'agent.work': {
    icon: Briefcase,
    zh: ['伙伴工作与交付', '通过 Nimi 协调伙伴任务、工作流程和成果交付。'],
    en: ['Partner work & deliverables', 'Coordinate partner tasks, workflows and deliverables through Nimi.'],
  },
  'agent.utopia.read': {
    icon: Compass,
    zh: ['读取洞天与伙伴近况', '查看伙伴的洞天场景、在线状态和共享手记。'],
    en: ['Read partner habitat state', 'View habitat scenes, partner presence and shared journals.'],
  },
  'agent.utopia.manage': {
    icon: MapPin,
    zh: ['管理伙伴洞天', '调整洞天场景、居住安排和环境。'],
    en: ['Manage partner habitats', 'Adjust habitat scenes, living arrangements and surroundings.'],
  },
  'realm.data': {
    icon: Database,
    zh: ['Realm 数据', '对 Nimi 管理的 Realm 数据发起操作，访问权限在使用时核验。'],
    en: ['Realm data', 'Request operations on Realm data managed by Nimi. Access is checked at the time of use.'],
  },
  'integration.consume': {
    icon: Plug,
    zh: ['集成服务', '使用外部服务，具体连接和操作需在「集成」中单独授权。'],
    en: ['Integration services', 'Use external services. Connections and actions require separate approval in Integrations.'],
  },
  'integration.provide': {
    icon: Share2,
    zh: ['提供集成工具与服务', '向 Nimi 提供本应用的工具或服务，长期许可在「集成」中管理。'],
    en: ['Provide integration tools', 'Offer tools and services to Nimi. Manage ongoing permissions in Integrations.'],
  },
  'remote.tunnel': {
    icon: Radio,
    zh: ['远程应用隧道', '让获准的网页客户端远程访问选定的本机应用功能。远程唤醒默认关闭。'],
    en: ['Remote app tunnel', 'Let approved web clients reach selected local app features. Remote wake is off by default.'],
  },
};

export function DemoAppAccess({ app, locale }: { app: HeroDemoAppItem; locale: 'zh' | 'en' }) {
  const zh = locale === 'zh';
  const capabilities = new Intl.ListFormat(locale).format(app.capabilities.map(({ label }) => label.toLowerCase()));
  return (
    <div className="demo-app-access" data-tour-anchor="access">
      <h2>{zh ? '声明的 Nimi Access' : 'Declared Nimi Access'}</h2>
      <InlineAlert tone="info" icon={<Info size={16} aria-hidden="true" />}>
        {zh ? '以下为应用声明，预览不会授予任何权限。'
          : 'The app requests the access listed below. This preview grants no permissions.'}
      </InlineAlert>
      <ul className="demo-access-list">
        {app.access.map(domain => {
          const { icon: Icon, [locale]: [title, description] } = accessInfo[domain];
          return (
            <li key={domain}>
              <span className="demo-access-icon"><Icon size={16} aria-hidden="true" /></span>
              <div>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <h3>{title}</h3>
                  <code>{domain}</code>
                </div>
                <p>{domain === 'runtime.consume' && capabilities
                  ? (zh ? `通过 Nimi 使用${capabilities}。` : `Use Nimi for ${capabilities}.`)
                  : description}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <h2>{zh ? '运行条件' : 'Run requirements'}</h2>
      <ul className="demo-access-list demo-run-requirements">
        {app.formats.some(format => format === 'pc') && (
          <li>
            <span className="demo-access-icon"><Activity size={16} aria-hidden="true" /></span>
            <p>{zh ? '桌面版由 Nimi 安装、启动并管理运行状态。' : 'Nimi installs, launches and monitors the desktop app.'}</p>
          </li>
        )}
        {capabilities && (
          <li>
            <span className="demo-access-icon"><Bot size={16} aria-hidden="true" /></span>
            <p>{zh ? '使用 AI 前，请先在「AI 模型」中完成配置。'
              : 'Choose models in the AI Models tab in Nimi Home before using AI features.'}</p>
          </li>
        )}
      </ul>
    </div>
  );
}
