<!-- nimi-docs: {"authority":["rule.nimi.platform.remote-clients.android-registration","rule.nimi.platform.remote-clients.android-development","rule.nimi.platform.ui-design-system.android-app-session","rule.nimi.zhiyu.local-partner-surface.android-entry","rule.nimi.platform.app-ecosystem.mobile-development-entry"],"sources":["packages/app-shell/src/mobile.ts","packages/app-shell/android","apps/zhiyu/src/mobile/main.tsx","apps/zhiyu/capacitor.config.ts","apps/zhiyu/android","app-tools/lib/mobile-development.mjs","examples/remote-runtime-mobile/README.md"]} -->

# 从 Android 应用连接用户的电脑

例如，让用户在手机里打开编辑器，把一段文字交给主电脑上的模型总结，再把结果送回原来的编辑框。手机通过 WebRTC 直连主电脑，连接中断时请保留用户输入，让用户决定是否重新发送。

## 开始前

- 使用现有的 Android 12+（`minSdk 31`）Capacitor 8 项目。准备 JDK 21、Android SDK、[配套的 Nimi 依赖](/zh/start/install#packages)和 `@capacitor/core@^8`、`@capacitor/app@^8`、`@capacitor/browser@^8`。
- 通过 `@nimiplatform/app-shell/mobile` 和原生 `NimiAppAccess` 插件连接。先在主电脑的 Nimi Home 登录并启用远程访问。
- 应用自行负责 Gradle 配置、签名、设备安装和分发。App Tools 没有 `create --carrier mobile` 模板或 APK 发布流程。iOS 需要独立适配。

## 1. 在 `nimi.app.yaml` 中声明 `mobile` 载体

将 `mobile` 加入 `carriers`，并在 `local_development.mobile.command` 中指向实际的 Android 启动脚本：

```yaml
schema_version: 2
app_id: com.example.companion
profile: standalone
manifest_role: submitted-input
carriers:
  - mobile
locales:
  en:
    display_name: My Companion
    summary: Summarize notes using a model configured on your PC.
app_access: [runtime.consume]
ai_slots:
  - slot_id: main
    capability_contract: text.generate
    label: Note summary
    required: true
storage_policy:
  kind: nimi-mediated-default
local_development:
  mobile:
    command: pnpm run dev:android
```

执行 `pnpm exec nimi-app dev --platform mobile` 时会直接调用该脚本。桌面端专用参数（`--resume`、注册项选择器、CDP 标志等）不适用于移动端。

## 2. 选择登录后返回应用的方式

日常 Android Debug 构建对接**官方 Realm** 时，默认使用经操作系统校验的 **HTTPS App Link**（`android-app-link`），只需注册实际的 debug 包名与 debug 签名指纹，不必为了联调先准备正式发布签名。仅在显式指定 `--realm local` 联调非生产本地 Realm 时，才使用私有 `android-dev-scheme`。

| 模式 | 回调载体 | 前置条件 |
| --- | --- | --- |
| 默认（官方 Realm，Debug 或 Release 构建） | `android-app-link` | 已准入的包名与签名证书指纹（Debug 或 Release）、HTTPS 回调 URI、域名下已发布 `/.well-known/assetlinks.json`，且通过系统 App Link 校验 |
| 显式 `--realm local` | `android-dev-scheme` | Debug 构建、已登记的包名与签名指纹、精确匹配的私有回调 Scheme，以及配套的非生产本地 Realm 与本地 Registry |

`@nimiplatform/app-shell/mobile` 与 Realm 强制执行两条安全边界：

- `android-dev-scheme` 无法证明域名归属，官方生产 Realm 与公共 Registry 一律拒绝该载体。
- 两种载体均通过系统浏览器完成官方 OAuth 登录与 PKCE/state 校验，并遵守与 Web 一致的 `app_access` 权限快照约束。

## 3. 集成 `@nimiplatform/app-shell/mobile` 与 `NimiAppAccess`

在现有的 Capacitor 8 Android 工程中完成以下步骤。

1. 安装 `@nimiplatform/app-shell`、`@nimiplatform/sdk` 以及 `@capacitor/core`、`@capacitor/app`、`@capacitor/browser`。
2. 在 `capacitor.config.ts` 中配置已准入的客户端与 Realm 参数（`plugins.NimiAppAccess`），并固定 `loggingBehavior: 'none'` 以避免登录回调参数写入 Android 系统日志：

```ts
// capacitor.config.ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.example.companion',
  appName: 'My Companion',
  webDir: 'dist-mobile',
  loggingBehavior: 'none',
  server: { androidScheme: 'https' },
  plugins: {
    NimiAppAccess: {
      realmBaseUrl: 'https://realm.nimi.ai',
      clientId: 'com.example.companion.android',
      redirectUri: 'https://companion.example.com/oauth/callback',
    },
  },
};

export default config;
```

3. 将网页资源构建到 `dist-mobile` 后，运行 `npx cap sync android` 将配置与内置的 `NimiAppAccessPlugin.java` 同步到 Android 工程。每次修改配置后都要重新同步。
4. 在 `document.body` 就绪后，在移动端渲染入口通过 `@nimiplatform/app-shell/mobile` 的 `createMobileNimiAppSession` 创建会话（参数需与 `capacitor.config.ts` 完全一致），并挂载到 `<nimi-shell>`：

```ts
// src/mobile/main.tsx
import { createMobileNimiAppSession } from '@nimiplatform/app-shell/mobile';

const session = createMobileNimiAppSession({
  appId: 'com.example.companion',
  clientId: 'com.example.companion.android',
  realmEnvironmentId: 'production',
  realmBaseUrl: 'https://realm.nimi.ai',
  officialWebBaseUrl: 'https://nimi.ai',
  redirectUri: 'https://companion.example.com/oauth/callback',
});

const shell = document.querySelector('nimi-shell') ?? document.createElement('nimi-shell');
shell.attachSession(session, { autoStart: false });
if (!shell.isConnected) document.body.appendChild(shell);
await session.start();
```

会话启动后，登录和 PC 连接可能仍在进行。每次操作前检查 `shell.scope`，为空时打开 `shell.openCenter({ section: 'account' })`，等用户完成连接后再调用 `scope.client`。参见[应用外壳](/zh/build/app-shell)。

运行时 `NimiAppAccess` 会校验实际安装包的包名、签名证书摘要与回调载体。

如需对照在桌面、Web 与 Android 之间共享同一 React 渲染层的完整 Capacitor 工程，可参考主仓库中的 [`apps/zhiyu`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)——特别是 [`apps/zhiyu/mobile-config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/mobile-config.ts)、[`apps/zhiyu/capacitor.config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/capacitor.config.ts)、[`apps/zhiyu/src/mobile/main.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/mobile/main.tsx) 与 [`apps/zhiyu/src/production/remote-entry.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/production/remote-entry.tsx)。

## 4. 移动端生命周期与真机测试

移动端会话严格遵循以下生命周期边界：

- **切入后台即断连**：应用进入后台时主动关闭当前 WebRTC Runtime 连接。
- **回到前台只校验、不重放**：恢复前台后先重新校验身份再重建连接，绝不自动重发消息或续传中断的流式输出。
- **独立登出**：在 Android 端退出登录只清理当前移动应用的会话，不影响 PC 端 Nimi Home 的登录状态。
- **真机测试**：在 Android 12+ 真机上完整测试 HTTPS App Link 登录回调、WebRTC 直连建立、一次真实能力往返、前后台切换以及在 Home 中暂停或撤销访问。使用 `adb -d reverse` 联调本地 Realm 时，USB 转发仅覆盖登录与信令，AI 流与文件仍要求手机与 PC 之间具备网络直连可达性。

## 5. 可选的 React Native 传输适配层

如果你的移动应用采用 **React Native** 而非 Capacitor，可参考 [`examples/remote-runtime-mobile/`](https://github.com/nimiplatform/nimi/tree/main/examples/remote-runtime-mobile)。它提供了一个可选的 `react-native-webrtc` 底层字节通道适配器（`createReactNativeRuntimePeer`），可作为 `peerFactory` 传入 `@nimiplatform/sdk/runtime/remote` 的 `connectRemoteRuntime`。

与 `@nimiplatform/app-shell/mobile` 不同，该适配器不包含登录与回调外壳：

- 必须在原生工程中正确链接 `react-native-get-random-values` 与 `react-native-webrtc`（无法在 Expo Go 或浏览器预览中运行）。
- 应用需自行实现符合已准入 Registry 来源的系统浏览器 OAuth 登录与 `android-app-link` 回调处理。

## Source Basis

- [`.nimi/spec/platform/remote-clients.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/remote-clients.authority.yaml)
- [`.nimi/spec/platform/ui-design-system.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/ui-design-system.authority.yaml)
- [`.nimi/spec/zhiyu/local-partner-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/zhiyu/local-partner-surface.authority.yaml)
- [`packages/app-shell/README.md`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/README.md)
- [`packages/app-shell/src/mobile.ts`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/src/mobile.ts)
- [`packages/app-shell/android`](https://github.com/nimiplatform/nimi/blob/main/packages/app-shell/android)
- [`apps/zhiyu/README.md`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/README.md)
- [`apps/zhiyu/src/mobile/main.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/src/mobile/main.tsx)
- [`apps/zhiyu/capacitor.config.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/zhiyu/capacitor.config.ts)
- [`app-tools/lib/mobile-development.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/mobile-development.mjs)
- [`examples/remote-runtime-mobile/README.md`](https://github.com/nimiplatform/nimi/blob/main/examples/remote-runtime-mobile/README.md)
