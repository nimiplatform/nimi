[App introduction and usage](NIMI_APP.md)

# 织羽开发

织羽默认使用 Nimi 账号，与既有伙伴的身份、Conversation、记忆及配置交互。Web 和 Desktop 共享产品 renderer，通过 SDK／Kit 的不同平台入口接入；应用不保管 Nimi 账号凭据，也不建立另一套伙伴或用户系统。

## 角色发现

发现页使用公开 `agents.listCharacters` / `agents.connectCharacter`。声明中的 `agent.acquire` 与原有 `agent.local` 分开：前者只承接 Realm 公开目录和 Runtime 建立／复用伙伴，后者承接已有伙伴交流。更新时需要匹配的 Runtime、SDK、Kit 和 native binding；不得把 Home 的 account-product client 注入普通 App。

远程来源也必须在其正式登记中声明 `agent.acquire`；修改 `nimi.app.yaml` 不会自动扩大已登记 Web/Android 的范围。来源声明变更需新 revision 和 Home 重新确认。开发配置和本地验收不代表公开发布；当前没有公开织羽网页或 Android 下载入口。

## Web 开发

从 Home 打开的角色链接在 URL 片段 `#sourceRef=…` 携带公开的角色来源。织羽登录并连接主电脑后，通过 `agent.acquire` 对应的 SDK 精确查询核对来源与本机伙伴。打开链接只读资料，成为伙伴或进入对话均由用户显式选择。

开发前需准备 Node/pnpm、版本匹配的 SDK/Kit/App Tools 以及已安装的 Nimi。常规开发默认连接官方 Realm：在 `local_development.web` 中填入实际获准的 HTTPS origin、回调地址和 client_id，再运行 `pnpm dev:web`（初始空值表示尚未配置，不得借用官方 manager 身份）。主机上的 Nimi Home 需已登录、开启远程接入并准备好伙伴；浏览器所在设备无需安装 Runtime。如需显式本地联调，使用以下 local 配置：

- App：`nimi.zhiyu`；客户端：`nimi.zhiyu.web.dev`。
- 本地来源为 `https://zhiyu.localhost:4472`，回调为同来源 `/`。使用包含该主机名的浏览器受信任证书，并为此精确来源登记本地 Realm 客户端。织羽通过自己的主机名隔离应用会话 Cookie。
- 环境与本地服务地址位于 `nimi.app.yaml` 的 `local_development.web.local`；启动使用 `pnpm dev:web -- --realm local`。

新来源需经 Registry 接纳并在主机 Home 确认一次；原来源在正常重连、开发重启或包更新时会复用既有许可。更改域名或回调地址即视为新来源，不能沿用旧来源的接纳状态。

1. 将 `.env.web.example` 复制为 `.env.web.local`，填写浏览器已信任证书的 key/cert 路径。现有本机文件可直接复用，不提交私钥。
2. 在织羽目录执行 `pnpm dev:web`，由 App Tools 的 Web 载体启动正式 HTTPS 入口。
3. 点击“使用 Nimi 账号登录”，完成官方页面流程后连接主 Runtime；首次使用来源时在主机 Home 确认。

浏览器已登录与 PC 在线是两个状态。断开只关闭当前 Runtime 连接；“退出此应用”结束当前应用上下文，不退出 Home 或其它应用。重新连接不会重复提交旧业务。真实功能验证必须走此入口，不能以直接 Vite 页面或构建成功代替。

常用命令在织羽目录运行：

```sh
pnpm typecheck
pnpm test
pnpm build:web
pnpm dev:web
```

`typecheck`、`test` 和两种 renderer 构建只消费已安装的公开包，不调用 Nimi 父仓脚本。输出 `dist-web/` 是网页资源，不是已部署网站。App Tools 提供的开发服务只协调身份和连接；生产托管需要相同的正式协调路由，AI／文件仍直达 PC，不加入 Relay 或网站后端业务转发。

正式 Web 资源通过 `pnpm build:web:release` 构建。按 [App Tools 的 Web 接入说明](../../app-tools/README.md) 提供正式来源、登录和回跳参数；官方登录 origin 使用 `https://nimi.ai`。Cloudflare Pages 部署包含 `dist-web/` 和根目录 `functions/`，Functions 配置 `NIMI_WEB_ORIGIN` 与 `NIMI_REALM_URL`。`public/_routes.json` 仅把 `/api/*` 交给协调函数，AI、Agent 与文件请求继续直连主 Runtime。构建成功不授予来源准入，也不代表正式部署或登录验收通过。

## 工作区源码联调

在 Nimi 仓库根目录安装依赖并准备当前 SDK／Kit，然后启动 Home：

```sh
pnpm install
pnpm dev:prepare
pnpm dev:desktop
```

在另一终端运行 `pnpm --filter @nimiplatform/zhiyu dev:web`。更新 SDK／Kit 源码后重新准备包，必要时重启 App 开发服务；织羽没有源码 alias 或仓库 CSS 扫描兜底。工作区的 `workspace:*` 只负责选择包，仍通过公开 exports 消费构建产物。

## 独立目录消费与更新

复制同一份织羽源码到独立目录，排除 `node_modules`、构建目录和本机 `.env*.local`；不要重新生成一个业务不同的样例。

1. 将 `package.json` 中 SDK、Kit 和 App Tools 的 `workspace:*` 改成所选完整包的版本。可从 npm 安装 SDK `0.24.0-rc.10`、Kit `0.24.0-rc.16` 与 App Tools `0.16.0-rc.9`。
2. 若使用本地源码包，在该目录的 `pnpm-workspace.yaml` 中通过 `overrides` 选定完整 `.tgz`，包括 Kit 需要的同版本 native optional 包。三者必须是兼容的目标组合；不得改成指向父仓源码目录的依赖。
3. 执行 `pnpm install`，保留实际 lockfile。随后运行上面的类型检查、测试和 Web 构建；复制 TLS 示例并填写本机路径后，通过原已批准来源启动。
4. 更新时先检查当前 Git 修改，再更换选定包／override，重新安装并按 package migration notes 修改应用调用。查看 diff，确认业务源码、App ID、来源、回调和用户自有修改未被覆盖，再运行受影响检查与真实业务。

同一开发版本号的两个 tarball 可能包含不同源码；请保留所选文件路径与 lock integrity，不要仅凭版本号判断更新是否成功。织羽是手写应用，不含 scaffold-managed glue，请勿通过伪造 scaffold lock 或运行 `sync` 覆盖业务入口。同目录下 Desktop 与 Web 的 `init/sync/check/test/build` 目前不由 App Tools 统一接管。

`build:electron` 构建仓库内的受监督开发 Host。原生织羽随 Nimi 安装包交付，Web 按各自来源部署。

## Desktop 联调

主机 Home 就绪后，App 命令使用当前 Home。普通开发先打开已安装 Nimi；源码联调先退出当前 Runtime，再启动源码 Nimi。在仓库根目录执行 `pnpm dev:zhiyu -- --list-registrations`，按返回的当前 selector 用 `pnpm dev:zhiyu -- --resume <selector>` 继续原登记。原生 App 经 Desktop supervisor 和正式 Host 接入，账号登录、切换与全局退出仍在 Home 管理。

`pnpm build` 检查共享 TypeScript 并构建原生 renderer；`dev:renderer` 只供纯布局调试，不能建立受保护 App 会话或证明伙伴调用成功。工作区环境说明见 [LOCAL_DEVELOPMENT.md](../../LOCAL_DEVELOPMENT.md)。

## 共享接入与验证边界

Web 使用 Kit `auth/app/web`，Desktop 使用 `auth/app/desktop`；两者共享 Provider、AccountControl 和 AccessGate。业务组件捕获当前 scope 的客户端，身份失效或断开时卸载旧视图。可选自有账号关联通过 Kit 输出当前上下文的 verified identity，网站自己的后端仍负责正式验证；织羽默认无需此关联层。

Web 已验证文本聊天、重开已有对话、伙伴配置，以及对话外观的预览、应用和清除。迁移共享接入与公开包后的页面复验单独记录。浏览器不支持启动原生 Avatar 或使用原生资源包投放入口；其它语音和媒体组合、公网连接按实际场景验证。Android 已有本机开发入口，正式 App Link 分发仍需单独验证。

## Android 普通开发与本地联调

Debug 构建默认连接官方 Realm。先登记 Android App Link，设置 `NIMI_ANDROID_CLIENT_ID`、`NIMI_ANDROID_REDIRECT_URI`（HTTPS），必要时设置自己的 `NIMI_ANDROID_PACKAGE_NAME`；默认 debug 包为 `ai.nimi.apps.zhiyu.dev`。为实际 debug 证书和包名发布 Digital Asset Links，然后运行 `pnpm dev:mobile`。无需 release APK、私有 Realm 仓库或本地 API server。没有正式来源配置时会明确报错，不会自动切到本地服务。

下面的 private-use Scheme 路径仅适用于显式 `NIMI_DEV_REALM=local` 的 Realm 维护者联调。

`src/mobile/main.tsx` 与 Web 共用 `production/remote-entry` 和同一 renderer。当前 Android 12+ 开发包为 `ai.nimi.apps.zhiyu.dev`，Nimi 客户端为 `nimi.zhiyu.android.dev`，配置位于 `capacitor.config.ts`。开发回调使用 `ai.nimi.apps.zhiyu.dev:/oauth/callback`，由 debug Manifest 声明，无需部署公网域名。

先在本机开发 Realm 使用的 Registry 中登记 `android-dev-scheme` 来源、精确回调、包名和实际 debug 签名指纹，沿用维护者接纳与 Home 首次确认流程。Realm 仅在非生产环境下接受显式本地 Registry 中的此类来源，生产环境与公共 Registry 均会拒绝。Kit 会核对 debug 宿主、安装包签名和回调；登录仍由系统浏览器完成，授权码/PKCE/state 与业务权限完全复用。该模式不提供 App Link 的域名证明，也不会将正式来源自动降级。

安装所选完整 SDK/Kit 与 Capacitor 包并配置 JDK/Android SDK 后，启动本机 Realm、官方登录 Web 和 Nimi Home。USB 设备允许调试后，可在 Android SDK 的 adb 命令目录准备登录与协调端口：

```sh
adb -d reverse tcp:3000 tcp:3000
adb -d reverse tcp:3002 tcp:3002
pnpm dev:mobile -- --realm local
```

`dev:mobile` 经 App Tools 调用应用自己的 `dev:android`，由 Capacitor 构建和运行。它不受 Desktop supervisor 托管。首次使用新来源时，用户在系统浏览器完成 Nimi 登录，并在 PC Home 确认该来源；普通同签名更新与重连不重复批准。

USB reverse 仅用于本机开发登录和 Realm 协调，AI 与文件仍通过手机与 Runtime 之间的既有直接 peer 通道传输，因此 PC 与手机需具备直连条件。请保留 `loggingBehavior: 'none'`，防止原生桥接调试日志记录登录参数。应用切入后台时会结束旧连接，回到前台时重新核对当前身份与技术连接，不会重放业务或续接旧流。

Debug 明文网络例外仅覆盖 localhost/127.0.0.1；其它目标仍要求 TLS。可通过 Gradle `-PnimiDebugKeystore=<path>` 使用自己的开发签名；指纹须与来源登记一致。当前工程使用 JDK 21、compileSdk 37、targetSdk 36、minSdk 31。Gradle 按已同步 callback 选择 App Link 或 local Scheme Manifest，构建前必须同步匹配的环境。App Link 的真实系统关联与登录验收不能由本地 Scheme 结果代替。

### Android 发行构建

准备正式 `NIMI_ANDROID_PACKAGE_NAME`、`NIMI_ANDROID_CLIENT_ID`、`NIMI_ANDROID_REALM_ENVIRONMENT_ID`、`NIMI_ANDROID_REALM_URL`、`NIMI_ANDROID_OFFICIAL_WEB_URL`、`NIMI_ANDROID_REDIRECT_URI` 与递增的 `NIMI_ANDROID_VERSION_CODE`。Realm、官方登录和回跳使用实际 HTTPS 地址。通过签名环境提供 `NIMI_ANDROID_KEYSTORE`、`NIMI_ANDROID_STORE_PASSWORD`、`NIMI_ANDROID_KEY_ALIAS` 和 `NIMI_ANDROID_KEY_PASSWORD`。

在织羽目录运行 `pnpm build:android:release`。命令用同一组配置构建 renderer、同步 Capacitor、组装签名 APK。按实际安装证书发布回跳域的 `/.well-known/assetlinks.json`，再核对 Registry 接纳、系统 App Link、正式登录及同签名升级。

发行输出为 `android/app/build/outputs/apk/release/app-release.apk`。正式包名、client、证书和回跳须作为同一来源由 Registry owner 接纳；本地工程签名构建只验证打包链，不可作为正式分发或真机 App Link 的通过依据。切回调试构建使用 `pnpm sync:android`，重新同步调试配置，避免沿用发行 assets。
