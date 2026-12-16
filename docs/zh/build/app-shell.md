<!-- nimi-docs: {"authority":["rule.nimi.platform.ui-design-system.remote-app-session","rule.nimi.platform.app-ecosystem.p-scaf-016b"],"sources":["packages/app-shell/src/core/types.ts","packages/app-shell/README.md","app-tools/lib/app-ast-checks.mjs","sdks/typescript/core/ai/config-selection.ts"]} -->

# 在应用内选择模型和管理连接

编辑器可以把模型选择按钮放在“总结”旁边。用户点击后在 **Nimi Center** 选择模型，仍可回到原来的编辑位置。账号登录、主电脑连接、伙伴管理和隧道状态也都能在这里查看。App Shell 提供这套界面，不限定你的前端框架。

## 选择导入路径

在 `managed-web` 或 `web` 项目中，从 `@nimiplatform/app-shell` 导入 `waitForNimiShell()`。下表列出不同运行环境如何加载其余功能。

| 子路径 | 体积与副作用 | 允许使用的载体 |
| --- | --- | --- |
| `@nimiplatform/app-shell` | `<2 KB`、零副作用；仅导出 `getNimiShell()`、`waitForNimiShell()` 与 TypeScript/DOM/JSX 类型契约 | **全部载体**（`managed-web`、`native`、`web`、`mobile`） |
| `@nimiplatform/app-shell/runtime` | 注册 `<nimi-shell>` 和 `<nimi-model-pill>`，提供无头会话与 Electron 渲染进程桥 | 仅限 **`native` Electron 渲染进程**（以及不走 `nimi-app` 的自托管外部站点） |
| `@nimiplatform/app-shell/mobile` | Android 12+ Capacitor 会话工厂（`createMobileNimiAppSession`）与 `NimiAppAccess` 原生插件 | 仅限 **`mobile` Android Capacitor 应用** |

对于 `managed-web` 和 `web`，开发时由 `nimiAppVitePlugin()` 注入脚本，发布后由桌面宿主或 Hosted Web 注入。脚本包括 `shell.js`、隧道需要的 `shell-preload.js` 和按需加载的 `agent-center.js`。在这些项目中手动引入 `/runtime` 或 `/mobile` 会导致 `nimi-app check` 的源码或产物检查失败。

## 挂载 App Shell 和快捷按钮

在页面 `<body>` 中挂载一次 `<nimi-shell>`。用户可以从窗口侧边查看连接状态并打开 Nimi Center，应用顶栏无需重复显示连接状态。如果断线导致任务中断，请在任务界面提示用户如何继续。

如果应用在当前页面打开伙伴管理面板，可以给 `<nimi-shell>` 加上 `handle-section="account"`，让侧边入口直接打开“连接与权限”。`shell.openCenter()` 的默认行为保持不变。

| 元素 | 作用 | 常用属性 |
| --- | --- | --- |
| `<nimi-shell>` | Shadow DOM 单例宿主，承载 Nimi Center（`概览`、`AI 模型`、`本地伙伴`、`连接与权限`） | `hide-handle`（仅当你提供了常驻替代入口时隐藏默认拉手）、`hide-models`、`hide-agents` |
| `<nimi-model-pill>` | 展示对应槽位当前绑定的模型、来源（`本地` / `本机服务` / `云端`）及本地校验状态，点击直达该槽位配置 | `slot-id="<id>"` — **必须使用 `slot-id`**，不要写成 HTML 原生属性 `slot` |

```html
<nimi-shell></nimi-shell>
<header>
  <nimi-model-pill slot-id="main"></nimi-model-pill>
</header>
```

## 获取 `shell.scope` 与控制 Nimi Center

`waitForNimiShell()` 返回时，用户可能还未登录，或尚未连上 Runtime。每次执行操作前都要读取当时的 `shell.scope`，两项都完成后它才可用。

```ts
import { waitForNimiShell } from '@nimiplatform/app-shell';

export async function runHelloTurn() {
  const shell = await waitForNimiShell();

  // 跨载体一致的 Runtime 客户端、功能可用性提示与当前会话取消信号。
  const scope = shell.scope;
  if (!scope) {
    shell.openCenter({ section: 'account' });
    return null;
  }

  // 发起推理前先检查目标槽位是否已完成配置。
  const slot = shell.getSlotState('main');
  if (
    !slot
    || slot.source === 'unset'
    || !['local-configured', 'cloud-configured', 'external-configured'].includes(slot.posture)
  ) {
    shell.openCenter({ section: 'models', slotId: 'main' });
    return null;
  }

  return scope.client.ai.scenario.execute(
    {
      type: 'text-generate',
      messages: [{ role: 'user', text: '你好，Nimi App' }],
    },
    { selection: { slotId: 'main' }, signal: scope.signal },
  );
}
```

### `NimiAppScope` 字段说明

当 `shell.snapshot.runtime.status === 'connected'` 时，`shell.scope` 非空并包含：

- `client`：`NimiAppRuntimeClient` — 适用于 `managed-web`、`native`、`web`、`mobile` 四种载体（刻意不包含仅限原生的 `auth`、`currentUser`、`host`）。
- `features`：`NimiAppFeatureAvailability` — 当前连接下的界面展示提示（Runtime 每次仍会独立鉴权）。
- `signal`：`AbortSignal` — 当会话结束、断开超过宽限期或被撤销时自动触发中止。
- `viewKey`：`string` — 账号或会话绑定切换时会更新，适合用作前端视图重置键，避免旧账号状态残留。

### 打开与关闭 Nimi Center

```ts
// 打开默认视图（多域或多槽位应用打开概览，单域应用直达对应页签）
shell.openCenter();

// 跳转到指定槽位、伙伴或账号连接页签
shell.openCenter({ section: 'models', slotId: 'main' });
shell.openCenter({ section: 'agents', agentHandle });
shell.openCenter({ section: 'account' });

shell.closeCenter();
```

### 槽位查询与常用方法

- `shell.getSlotState(slotId)` / `shell.listSlotStates()` — 返回 `NimiShellSlotState`（包含 `slotId`、`capabilityContract`、`label`、`modelName`、`source`、`verificationState`、`posture`、`localOnly`、`voiceId`、`voiceName`）。判断槽位是否已配置时，请对照 SDK 的 `ModelConfigCapabilityPosture` 值（`'local-configured' | 'cloud-configured' | 'external-configured'`），切勿比较 `'ready'`——`posture` 表示**配置状态**而非运行就绪态。接入外部执行器（如 Ollama 或 ComfyUI）时，请注意区分三个相关字段：槽位声明中的允许路由数组 `allowedRoutes: ['external']`、胶囊标签的来源字段 `source: 'local-service'`（界面显示为`本机服务`），以及槽位配置态 `posture: 'external-configured'`。
- `shell.refreshSlots()` — 从 Runtime 重新刷新槽位状态。
- `shell.seedSlotsFromAccountDefault()` — 使用用户的账号默认配置填充尚未配置的空槽位，不会覆盖已保存的选择。
- `shell.tunnelStatus` — 查看 `pc-app-tunnel` 应用当前的 `NimiShellTunnelStatus`（`ready`、`app-not-running`、`waking`、`wake-failed`、`unavailable`）。

## 运行期声明槽位（`setDeclaredSlots`）

`nimi.app.yaml` 中的静态 `ai_slots` 定义了应用的基准槽位与策略下限。如果界面需要本地化槽位名称/描述，或需要将多个能力入口映射到同一条 Runtime AIConfig 记录（如 Nimi Lab 通过 `recordSlotId: 'main'` 共享记录），可调用 `shell.setDeclaredSlots(slots)`：

```ts
shell.setDeclaredSlots([
  {
    slotId: 'text.generate',
    recordSlotId: 'main',
    capabilityContract: 'text.generate',
    label: t('slots.textGenerate'),
    description: t('slots.textGenerateDesc'),
    required: true,
  },
  {
    slotId: 'image.upscale',
    recordSlotId: 'main',
    capabilityContract: 'image.upscale',
    label: t('slots.imageUpscale'),
    localOnly: true,
  },
]);
```

当已有 `slotId` 的 `allowedRoutes`、`localOnly`、`capabilityContract`、`recordSlotId` 或 `requiredFeatures` 发生变化时，App Shell 会立即清除候选缓存并重建当前打开的槽位面板。运行期声明只负责界面展示与记录映射，永远不会放宽清单强制的 `local_only` 下限或扩大 `app_access` 权限边界。

## 生命周期事件与权限撤销处理

在 `<nimi-shell>` 元素上监听强类型事件：

| 事件名 | `detail` 结构 | 使用场景 |
| --- | --- | --- |
| `nimi:ready` | `{ shell, snapshot }` | Shell 元素完成初始化 |
| `nimi:scope-change` | `{ scope, viewKey }` | Runtime 作用域建立、轮换或清空；此时应重新加载账号维度数据 |
| `nimi:state-change` | `{ snapshot }` | 身份状态、连接阶段（`gathering`、`waiting-for-pc`、`awaiting-pc-approval`、`connecting`、`connected`、`closed`）或错误信息变化 |
| `nimi:slot-change` | `{ slotId, slot }` | 槽位绑定的模型、音色或配置状态变化 |
| `nimi:disconnected` | `{ manual, retained }` | 连接断开；`retained: true` 表示在断连宽限期内可暂时保留未提交草稿 |
| `nimi:revoked` | `{ reasonCode? }` | 权限被撤销或用户登出——**必须立即中止在途请求并清空敏感草稿与缓存列表** |
| `nimi:open-agent-center` | `{ agentHandle? }` | 供内嵌 Kit 伙伴面板的宿主按需接管跳转 |

```ts
shell.addEventListener('nimi:revoked', (event) => {
  activeAbortController?.abort();
  clearSensitiveDraftsAndLists();
  console.info('访问权限已撤销：', event.detail.reasonCode);
});
```

## 宿主 CSS 自定义变量

Nimi Center 运行在隔离的 Shadow DOM 内，不会受应用全局样式破坏。你可以通过四个 CSS 变量微调外观以匹配应用主题：

```css
:root {
  --nimi-shell-tone: auto;        /* light | dark | auto */
  --nimi-shell-accent: #1476D4;   /* 默认 #1476D4；前景色自动计算并满足 WCAG AA >= 4.5:1 对比度 */
  --nimi-shell-radius: 12px;      /* 默认 12px */
  --nimi-shell-z-index: 2147483000;
}
```

请保持 `nimi.app.yaml` 中的 `surface_tone` 与 `--nimi-shell-tone` 一致。

## Source Basis

- [`packages/app-shell/src/core/types.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/core/types.ts)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`app-tools/lib/app-ast-checks.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-ast-checks.mjs)
- [`sdks/typescript/core/ai/config-selection.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/config-selection.ts)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
