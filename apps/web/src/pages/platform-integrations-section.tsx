import { useState } from 'react';
import {
  Check,
  Lock,
  PowerOff,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { LandingLocale } from '../landing/i18n/locale.js';

// @nimi-authority: rule.nimi.runtime.integration.custody
// @nimi-authority: rule.nimi.runtime.integration.standing-permission
// @nimi-authority: rule.nimi.runtime.integration.native-messaging

export type IntegrationChannelId =
  | 'weixin'
  | 'qq'
  | 'telegram'
  | 'feishu'
  | 'onebot'
  | 'mcp'
  | 'nimi-app';

type ConsumerAppId = 'zhiyu' | 'vane' | 'parentos';

interface ChannelItem {
  id: IntegrationChannelId;
  iconSrc: string;
  name: string;
  hint: string;
}

interface ConsumerAppSpec {
  id: ConsumerAppId;
  name: string;
  icon: string;
  handleCode: string;
  scopeText: string;
  revokedText: string;
}

interface IntegrationsCopy {
  stageAriaLabel: string;
  sourcesHeading: string;
  gateHeading: string;
  consumersHeading: string;
  gateTitle: string;
  gateRuntimeTag: string;
  vaultBadge: string;
  vaultDetail: string;
  passBadge: string;
  passAllRevokedBadge: string;
  passHandles: readonly string[];
  appLiveBadge: string;
  appCutBadge: string;
  appToggleToCutAria: (name: string) => string;
  appToggleToRestoreAria: (name: string) => string;
  statusAllActive: string;
  statusPartial: (revokedNames: string, activeCount: number) => string;
  statusAllRevoked: string;
  restoreAllAction: string;
  channels: readonly ChannelItem[];
  consumerApps: readonly ConsumerAppSpec[];
  guarantees: readonly { title: string; detail: string }[];
}

const SOURCE_Y = [17, 57, 97, 137, 177, 217, 257] as const;
const CONSUMER_Y = [42, 137, 232] as const;
const PASS_EXIT_Y = 204;

const INTEGRATIONS_COPY: Readonly<Record<LandingLocale, IntegrationsCopy>> = {
  zh: {
    stageAriaLabel: '连接与应用授权示意图',
    sourcesHeading: '连接的服务与应用',
    gateHeading: '按操作授权',
    consumersHeading: '选择应用，体验收回授权',
    gateTitle: 'Nimi 连接权限',
    gateRuntimeTag: '本机 Runtime',
    vaultBadge: '凭据由 Runtime 保管',
    vaultDetail: '应用可以调用已授权的操作，无需读取原始密钥。',
    passBadge: '仅允许已授权的操作',
    passAllRevokedBadge: '已收回全部授权，连接设置仍然保留',
    passHandles: ['conn_wx_*', 'conn_tg_*', 'conn_mcp_*'],
    appLiveBadge: '已授权',
    appCutBadge: '已收回',
    appToggleToCutAria: (name) => `收回 ${name} 的访问权限`,
    appToggleToRestoreAria: (name) => `恢复 ${name} 的访问权限`,
    statusAllActive: '试着收回一款应用的权限，看看其他应用会怎样。',
    statusPartial: (revokedNames, activeCount) => `已收回「${revokedNames}」的权限，仍有 ${activeCount} 款应用可用`,
    statusAllRevoked: '已收回所有应用的权限，连接设置仍然保留。',
    restoreAllAction: '全部恢复',
    channels: [
      { id: 'weixin', iconSrc: '/demo/integration-logos/weixin.png', name: '微信', hint: 'Nimi Home 手机扫码配对' },
      { id: 'qq', iconSrc: '/demo/integration-logos/qq-official.png', name: 'QQ 机器人', hint: '在 Home 中保存官方机器人凭据' },
      { id: 'telegram', iconSrc: '/demo/integration-logos/telegram.svg', name: 'Telegram', hint: '配置一次 Bot Token，按需授权给多款应用' },
      { id: 'feishu', iconSrc: '/demo/integration-logos/feishu.svg', name: '飞书', hint: '手机飞书扫码创建个人机器人' },
      { id: 'onebot', iconSrc: '/demo/integration-logos/onebot-v11.png', name: 'OneBot v11', hint: '支持本机回环或带鉴权连接' },
      { id: 'mcp', iconSrc: '/demo/integration-logos/mcp.svg', name: 'MCP 知识与工具', hint: '统一接入外部文档与工具服务' },
      { id: 'nimi-app', iconSrc: '/logo.svg', name: 'Nimi 应用互调', hint: '运行中的 Nimi 应用按授权互相调用' },
    ],
    consumerApps: [
      {
        id: 'zhiyu',
        name: '织羽',
        icon: '/demo/zhiyu-icon.png',
        handleCode: 'conn_wx_7a3f',
        scopeText: '仅收发已允许私聊的新消息',
        revokedText: '已收回该应用的访问权限',
      },
      {
        id: 'vane',
        name: 'Vane',
        icon: '/demo/vane-icon.png',
        handleCode: 'conn_mcp_docs',
        scopeText: '按授权范围查阅资料与工具',
        revokedText: '已收回该应用的访问权限',
      },
      {
        id: 'parentos',
        name: 'ParentOS',
        icon: '/demo/parentos-icon.png',
        handleCode: 'conn_tg_2b8d',
        scopeText: '使用共享通道收发日程与提醒',
        revokedText: '已收回该应用的访问权限',
      },
    ],
    guarantees: [
      { title: '凭据保管', detail: '应用无需读取原始密钥' },
      { title: '单独授权', detail: '安装后仍需为具体连接授权' },
      { title: '私有存储', detail: '各应用分别保存收到的图片和语音' },
      { title: '共享连接', detail: '可以分别管理每款应用的权限' },
    ],
  },
  en: {
    stageAriaLabel: 'How apps use authorized connections',
    sourcesHeading: 'Services and apps',
    gateHeading: 'Permissions by operation',
    consumersHeading: 'Select an app to try revoking access',
    gateTitle: 'Nimi permissions',
    gateRuntimeTag: 'Local Runtime',
    vaultBadge: 'Runtime keeps the credentials',
    vaultDetail: 'Apps use approved operations without receiving the raw credentials.',
    passBadge: 'Only approved actions are available',
    passAllRevokedBadge: 'Access revoked. Connection settings are retained.',
    passHandles: ['conn_wx_*', 'conn_tg_*', 'conn_mcp_*'],
    appLiveBadge: 'Allowed',
    appCutBadge: 'Revoked',
    appToggleToCutAria: (name) => `Revoke access for ${name}`,
    appToggleToRestoreAria: (name) => `Restore access for ${name}`,
    statusAllActive: 'Try revoking access for one app and see what happens to the others.',
    statusPartial: (revokedNames, activeCount) => `Access revoked for ${revokedNames} · ${activeCount} other ${activeCount === 1 ? 'app' : 'apps'} unaffected`,
    statusAllRevoked: 'All app access revoked. Connection settings are still available.',
    restoreAllAction: 'Restore all',
    channels: [
      { id: 'weixin', iconSrc: '/demo/integration-logos/weixin.png', name: 'WeChat', hint: 'Scan official QR inside Nimi Home' },
      { id: 'qq', iconSrc: '/demo/integration-logos/qq-official.png', name: 'QQ Bot', hint: 'Save official bot credentials once in Home' },
      { id: 'telegram', iconSrc: '/demo/integration-logos/telegram.svg', name: 'Telegram', hint: 'Add a Bot token once and grant access per app' },
      { id: 'feishu', iconSrc: '/demo/integration-logos/feishu.svg', name: 'Feishu', hint: 'Scan QR to connect a personal bot' },
      { id: 'onebot', iconSrc: '/demo/integration-logos/onebot-v11.png', name: 'OneBot v11', hint: 'Local loopback or authenticated connection' },
      { id: 'mcp', iconSrc: '/demo/integration-logos/mcp.svg', name: 'MCP Tools', hint: 'Connect external docs and tool servers' },
      { id: 'nimi-app', iconSrc: '/logo.svg', name: 'Nimi Apps', hint: 'Running Nimi apps share authorized actions' },
    ],
    consumerApps: [
      {
        id: 'zhiyu',
        name: 'Zhiyu',
        icon: '/demo/zhiyu-icon.png',
        handleCode: 'conn_wx_7a3f',
        scopeText: 'New messages in permitted DMs only',
        revokedText: 'Access revoked for this app',
      },
      {
        id: 'vane',
        name: 'Vane',
        icon: '/demo/vane-icon.png',
        handleCode: 'conn_mcp_docs',
        scopeText: 'Scoped external docs and tool calls',
        revokedText: 'Access revoked for this app',
      },
      {
        id: 'parentos',
        name: 'ParentOS',
        icon: '/demo/parentos-icon.png',
        handleCode: 'conn_tg_2b8d',
        scopeText: 'Shared bot channel for family alerts',
        revokedText: 'Access revoked for this app',
      },
    ],
    guarantees: [
      { title: 'Private credentials', detail: 'Apps can connect without receiving keys' },
      { title: 'Separate permission', detail: 'Installation alone grants no connection access' },
      { title: 'App storage', detail: 'Each app keeps its own received media' },
      { title: 'Shared connections', detail: 'Manage each app’s permissions separately' },
    ],
  },
};

export function PlatformIntegrationsSection({
  locale,
}: {
  locale: LandingLocale;
}) {
  const ui = INTEGRATIONS_COPY[locale];
  const [hoveredChannel, setHoveredChannel] = useState<IntegrationChannelId | null>(null);
  const [revokedApps, setRevokedApps] = useState<Readonly<Record<ConsumerAppId, boolean>>>({
    zhiyu: false,
    vane: false,
    parentos: false,
  });

  const revokedList = ui.consumerApps.filter((app) => revokedApps[app.id]);
  const activeCount = ui.consumerApps.length - revokedList.length;
  const allRevoked = activeCount === 0;

  const statusText = allRevoked
    ? ui.statusAllRevoked
    : revokedList.length > 0
      ? ui.statusPartial(revokedList.map((app) => app.name).join(locale === 'zh' ? '、' : ', '), activeCount)
      : ui.statusAllActive;

  function toggleApp(id: ConsumerAppId) {
    setRevokedApps((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function restoreAll() {
    setRevokedApps({ zhiyu: false, vane: false, parentos: false });
  }

  return (
    <div className="platform-integration-broker-stage" role="region" aria-label={ui.stageAriaLabel}>
      {/* Compact 3-Column Stage Header */}
      <div className="platform-shield-stage-bar">
        <span className="platform-shield-col-head">{ui.sourcesHeading}</span>
        <span className="platform-shield-col-head is-center">{ui.gateHeading}</span>
        <span className="platform-shield-col-head is-right">{ui.consumersHeading}</span>
      </div>

      {/* 5-Track Panoramic Flow: 7 Sources -> Fan-In SVG -> Gate Core -> Fan-Out SVG -> 3 Toggleable Apps */}
      <div className={`platform-shield-flow${allRevoked ? ' is-all-revoked' : ''}`}>
        {/* Track 1: All 7 External Sources */}
        <div className="platform-shield-sources">
          {ui.channels.map((ch) => {
            const isHovered = hoveredChannel === ch.id;
            return (
              <div
                key={ch.id}
                data-integration={ch.id}
                tabIndex={0}
                title={ch.hint}
                aria-label={`${ch.name} — ${ch.hint}`}
                className={`platform-shield-source-item${isHovered ? ' is-highlighted' : ''}`}
                onMouseEnter={() => setHoveredChannel(ch.id)}
                onMouseLeave={() => setHoveredChannel((prev) => (prev === ch.id ? null : prev))}
                onFocus={() => setHoveredChannel(ch.id)}
                onBlur={() => setHoveredChannel((prev) => (prev === ch.id ? null : prev))}
              >
                <img src={ch.iconSrc} alt="" width={18} height={18} loading="lazy" />
                <span>{ch.name}</span>
              </div>
            );
          })}
        </div>

        {/* Track 2: 7-to-1 Fan-In SVG */}
        <svg
          className="platform-shield-svg platform-shield-fan-in"
          viewBox="0 0 72 274"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="shieldInGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#94a3b8" />
              <stop offset="100%" stopColor="#11bce2" />
            </linearGradient>
          </defs>
          {ui.channels.map((ch, idx) => {
            const y = SOURCE_Y[idx]!;
            const d = `M 0 ${y} C 36 ${y}, 38 137, 72 137`;
            const isHighlighted = hoveredChannel === ch.id;
            return (
              <g key={ch.id}>
                <path
                  d={d}
                  className={`platform-shield-in-track${isHighlighted ? ' is-highlighted' : ''}`}
                />
                <path
                  d={d}
                  pathLength={100}
                  className={`platform-shield-in-pulse${isHighlighted ? ' is-highlighted' : ''}`}
                  stroke="url(#shieldInGrad)"
                  style={{ animationDelay: `${(idx * 0.42).toFixed(2)}s` }}
                />
              </g>
            );
          })}
          <circle cx="70" cy="137" r="4.5" className="platform-shield-port-in" />
        </svg>

        {/* Track 3: Center Security Gate Chamber */}
        <div className="platform-shield-gate">
          <div className="platform-shield-gate-head">
            <span className="platform-shield-hub-pill">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>{ui.gateTitle}</span>
            </span>
            <span className="platform-shield-gate-tag">{ui.gateRuntimeTag}</span>
          </div>

          <div className="platform-shield-gate-lanes">
            {/* Upper Lane: Local Vault Wall (0% exposed) */}
            <div className="platform-shield-lane is-vault">
              <div className="platform-shield-lane-top">
                <span className="platform-shield-callout-tag is-danger">
                  <Lock size={11} aria-hidden="true" />
                  {ui.vaultBadge}
                </span>
                <svg
                  className="platform-shield-mini-barrier"
                  viewBox="0 0 64 16"
                  aria-hidden="true"
                >
                  <line x1="2" y1="8" x2="54" y2="8" className="platform-shield-path-secret" />
                  <line x1="2" y1="8" x2="54" y2="8" pathLength={100} className="platform-shield-pulse-secret" />
                  <line x1="59" y1="2" x2="59" y2="14" className="platform-shield-wall-bar" />
                </svg>
              </div>
              <p>{ui.vaultDetail}</p>
            </div>

            {/* Lower Lane: Scoped Opaque Handles Pass-Through */}
            <div className={`platform-shield-lane is-pass${allRevoked ? ' is-cut' : ''}`}>
              <div className="platform-shield-lane-top">
                <span className={`platform-shield-callout-tag ${allRevoked ? 'is-muted' : 'is-safe'}`}>
                  {allRevoked ? <PowerOff size={11} aria-hidden="true" /> : <Check size={11} aria-hidden="true" />}
                  {allRevoked ? ui.passAllRevokedBadge : ui.passBadge}
                </span>
              </div>
              <div className="platform-shield-handle-row">
                {ui.passHandles.map((code) => (
                  <code key={code}>{code}</code>
                ))}
                <span className={`platform-shield-out-wire${allRevoked ? ' is-cut' : ''}`} aria-hidden="true">
                  <i />
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Track 4: 1-to-3 Fan-Out SVG (Per-App Live / Cut) */}
        <svg
          className="platform-shield-svg platform-shield-fan-out"
          viewBox="0 0 78 274"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="shieldAllowGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#05dc78" />
              <stop offset="55%" stopColor="#11bce2" />
              <stop offset="100%" stopColor="#1476d4" />
            </linearGradient>
          </defs>
          <circle
            cx="2"
            cy={PASS_EXIT_Y}
            r="4.5"
            className={allRevoked ? 'platform-shield-port-cut' : 'platform-shield-port-out'}
          />
          {ui.consumerApps.map((app, idx) => {
            const y = CONSUMER_Y[idx]!;
            const isCut = revokedApps[app.id];
            const d = `M 0 ${PASS_EXIT_Y} C 36 ${PASS_EXIT_Y}, 40 ${y}, 78 ${y}`;
            const midY = Math.round((PASS_EXIT_Y + y) / 2);
            return (
              <g key={app.id}>
                <path
                  d={d}
                  className={isCut ? 'platform-shield-path-cut' : 'platform-shield-path-safe'}
                />
                {!isCut && (
                  <path
                    d={d}
                    pathLength={100}
                    className="platform-shield-pulse-safe"
                    stroke="url(#shieldAllowGrad)"
                    style={{ animationDelay: `${(idx * 0.6).toFixed(2)}s` }}
                  />
                )}
                {isCut ? (
                  <line
                    x1="44"
                    y1={midY - 8}
                    x2="44"
                    y2={midY + 8}
                    className="platform-shield-revoke-bar"
                  />
                ) : (
                  <circle cx="75" cy={y} r="3.5" className="platform-shield-port-out" />
                )}
              </g>
            );
          })}
        </svg>

        {/* Track 5: 3 Independently Toggleable Consumer Apps */}
        <div className="platform-shield-consumers">
          {ui.consumerApps.map((app) => {
            const isCut = revokedApps[app.id];
            return (
              <button
                key={app.id}
                type="button"
                data-consumer-app={app.id}
                className={`platform-shield-app-card${isCut ? ' is-revoked' : ''}`}
                aria-pressed={isCut}
                aria-label={isCut ? ui.appToggleToRestoreAria(app.name) : ui.appToggleToCutAria(app.name)}
                onClick={() => toggleApp(app.id)}
              >
                <div className="platform-shield-app-card-head">
                  <span className="platform-shield-app-identity">
                    <img src={app.icon} alt="" width={22} height={22} loading="lazy" />
                    <strong>{app.name}</strong>
                  </span>
                  <span className={`platform-shield-app-status${isCut ? ' is-cut' : ' is-live'}`}>
                    {isCut ? <PowerOff size={11} aria-hidden="true" /> : <Check size={11} aria-hidden="true" />}
                    <span>{isCut ? ui.appCutBadge : ui.appLiveBadge}</span>
                  </span>
                </div>
                <div className="platform-shield-app-card-meta">
                  <span>{isCut ? app.revokedText : app.scopeText}</span>
                  {!isCut && <code>{app.handleCode}</code>}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Feedback Strip for Per-App Revoke */}
      <div className="platform-shield-status-strip" aria-live="polite">
        <span className={`platform-shield-status-dot${allRevoked ? ' is-cut' : revokedList.length > 0 ? ' is-partial' : ''}`} aria-hidden="true" />
        <p>{statusText}</p>
        {revokedList.length > 0 && (
          <button
            type="button"
            className="platform-shield-restore-all-btn"
            onClick={restoreAll}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{ui.restoreAllAction}</span>
          </button>
        )}
      </div>

      {/* Quiet 4-Item Inline Typographic Strip */}
      <div className="platform-shield-guarantees">
        {ui.guarantees.map((item) => (
          <div key={item.title} className="platform-shield-guarantee-item">
            <strong>{item.title}</strong>
            <span>{item.detail}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
