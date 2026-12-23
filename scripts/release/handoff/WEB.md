# 官网与业务交界

将 `product/integration-boundary.json`（及兼容镜像 `facts/website.json`）作为正式集成边界契约。公共网站路由清单（`routes.json`）由 `nimi-creative` 公共站构建产物权威提供，主仓不再从旧 Landing React 路由推导全站公开地址。所有配置均是公开标识；接手内容维护不包含切换生产流量或迁移账户系统的授权。

## 路由和部署

| 地址 | 兼容要求 |
| --- | --- |
| https://nimi.ai/ | 保留 /index.html。www.nimi.ai、web.nimi.ai、nimi.xyz、www.nimi.xyz 的门户请求用 308 回规范域，保留路径和 query。不要吞掉独立 App 子域 |
| /home、/apps、/platform、/developers、/download、/code-signing | 保留 .html 别名。/home 是介绍，登录后的 Home Web 在 /account。/apps/:slug 提供产品详情，服务器端生成分享元数据。保留 /privacy、/terms、robots、sitemap、OG 图和 favicon。/blueyard 与 .html 变体返回 410。陌生页不得当有效详情 |
| ?lang=zh 与 ?lang=en | 官网语言选择跟随链接，其他 query 原样保留。Docs 使用 / 与 /zh/ 的路径映射、无扩展名链接及原有锚点，不能将 /zh/agent 改到官网。保留 /agent、/llms.txt、两种语言的 /start/develop-with-ai |
| /login、/register、/account/* | 动态 React 路由深链必须能直接刷新。保留 recovery、2fa、oauth/callback、connect、runtime 的原地址和交互。账户面不能被营销页 fallback 或缓存接管。/api 与其子路径在门户 Worker 返回 404。不要新建同名代理 |
| /.well-known/nimi-apps、子路径、/sitemap.xml | 维持现有只读目录服务及动态分享/站点地图。普通静态 HTML 不能替代这些入口。保留 GET、HEAD、ETag 和 If-None-Match 的语义。门户拒绝其他方法，账户交互由 Realm 契约处理 |
| https://docs.nimi.ai | 单独构建。部署前检查 VitePress 静态解析、两套导航、404、llms 与复制功能。配置中的 GitHub 编辑地址由接收方决定何时切换 |

源码入口见 facts/website.json 的 sources。兼容性按外部 URL 复查，尤其是历史 .html、带查询的账户深链、登录返回、App 注册来源、个人主页与外部分享。不要根据字符串拼接新 OAuth、安装或设备回调。`/account/explore` 与社交管理属于登录后业务，不能无依据搬成匿名广场。

## 账号和主电脑

1. 官网可以引导用户主动进入登录、账号、会话、安全、好友、隐私、数据和支持页。凭据与多因素输入留在官方浏览器流程，Realm 决定身份和同意。令牌不放在链接、站点持久存储、静态配置、日志或统计事件。使用正式 SDK，带凭证的请求遵循精确 Origin 和 Realm 自有 HttpOnly/Secure Cookie 约束。不要把目录的匿名 CORS 规则套在登录接口上。
2. 桌面登录由 Runtime 发起，系统浏览器打开服务方给出的 URL，宿主处理一次性回环返回。保留 /account/connect 授权表单和验证。不能把登录页当桌面授权地址，不能在新站转存授权回调。身份提供商关联走 /account/oauth/callback。浏览器地址中的 state、intent 等不缓存、不进分析平台，拒绝未知返回目标。不要提供任意跳转器。
3. 首次绑定由已验证的 PC 端发起。用户在 https://nimi.ai/account/runtime 核对当前账号、电脑和操作后确认，变更或重新初始化不会自动搬迁旧 PC 上的数据。只打开静态页面无法建立绑定。Web 管理客户端的注册来源和精确回调见 website.json。授权解绑、清空、停服等必须保留确认和影响说明。
4. 浏览器与 Android 使用各自获准来源，按范围连接同一账号的在线主 Runtime。常规小范围来源在交互同意后可自动准入。官方管理、隧道、较宽的 Agent 或 Integration 权限需 PC Home 明确确认。新增或改变来源需要重新核实。网络必须支持直接 WebRTC，支持 STUN 发现，不承诺 TURN、中继、跨主机同步或自动重放。
5. 经确认后，/account/runtime 可管理获准来源、查看状态、暂停或恢复、配置已有 App 的模型及停止 Runtime。关网页只断开连接，停止后需回电脑重启。/account/apps 进入登录后目录。Web App 使用自己的 HTTPS 地址和会话，不能继承 Home 管理权限。未安装本地客户端的浏览器可看官网、文档、目录和实际验证过的访客功能。远程 AI 仍依赖绑定的主 PC。

## 目录与状态

匿名 GET `https://nimi.ai/.well-known/nimi-apps/home` 用于分类、推荐和分区。GET 同一基址去掉 `/home` 取产品页，以 `?after=<next>` 翻到 null。GET `/<slug>` 读详情。q 上限 160，limit 1–50，sort 取 featured、updated、name。origin 区分 nimi-official、open-source-adapted、community，carrier 取 desktop、hosted-web、bundled，os 取 windows、macos。请求 Accept application/json、credentials omit、redirect error。入口无需私有凭据。示例只读取元数据。

```js
const base = 'https://nimi.ai/.well-known/nimi-apps'
const res = await fetch(base + '?limit=10', {
  credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' }
})
if (!res.ok) throw Error(String(res.status))
const page = await res.json()
if (page.schema_version !== 2 || !Array.isArray(page.products)) throw Error('schema')
console.log(page.revision, page.products.map(p => p.app_id))
```

完整消费需要校验所有字段。包内 facts/apps.json 提供经 Storefront v2 结构检查的 home、逐项详情和 Web 入口。App 的长期主键是 detail.app_id，slug 负责路由。产品卡和详情的 revision、标识和版本必须一致。active_revision 是展示资料维度。已观察到接口切换与短缓存错位，重新读同一批，不将冲突字段拼在一起。

| 需要展示 | 数据和限制 |
| --- | --- |
| 文案和署名 | names、taglines、summaries、storefront.locales、technical.localization。精确 locale → 基础语言 → 默认 → en。区分 publisher、technical.author、repository、upstream、license。缺作者或适配者资料时只标明实际发布者和上游，不猜个人。Markdown 视为外部输入，清理 HTML、外链和图片 |
| 设备、版本 | pc_target_releases 按目标给出版本、大小与运行类型。desktop-universal 在已支持的 PC 宿主范围内通用。macos-aarch64 和 windows-x86_64 是 App 目标，别用更新网关的拼法。web.version 与 technical.version、displayed_version 分开。缺最低 Home 版本时交给 Home 校验 |
| 需求、权限和隐私 | technical.ai_slots 的 required、app_access、storage_policy、safety_profile 和发行版说明。Web 单独看 webEntry.slots、accessMode、mode 和 web.safety_profile。能力列表不代表全部必需。说明 App 直连外网、敏感数据、共享、第三方账号、遥测和商业功能。没有价格字段或声明不能推导免费。运营费用、数据保留和上游条款仍需提供方确认 |
| 图片 | media.icon、capsule_wide、hero_banner，storefront.media.showcase 和可选的 locale、尺寸变体。保留原比例和焦点。使用返回的 https://media.nimi.ai/ 内容寻址地址。仅限相应产品介绍用途的来源记录，不对衍生广告、人物、第三方品牌或素材另行授权 |
| 获取 | PC 调用者引导至 Home → 应用 → 搜索、检查并安装，不推送自动安装，不构造 nimi:// 安装链接。Web 只能打开已核实且未阻止的 web.url，建议新窗口隔离 opener。不能根据 slug 补齐不存在的 Web 版。没有对外认可的一键安装 Deep Link。已有入口以 HTTPS 详情页为准 |

若 blocked、pending、撤回、校验冲突、目标丢失或详情失效，隐藏相应操作并提示暂不可用。404 与超时分开处理，网络故障不宣称下架。storefront_only 允许独立检查 Web，不能猜有 PC 包。product_only 不补造营销素材。撤回后停止新分发并复查缓存、搜索、分享和历史入口，不能从目录变化推断已安装副本被删除。登录后授权撤销、目录下架和产品更新是不同操作。

## 下载与信任

- 产品使用 install.nimi.ai 的 `/nimi/v2/{beta|stable}/{macos-arm64|windows-amd64}/latest.json`。网站无须在浏览器中跨域验签，可在工程受信构建环节验证并提供同源展示资料。普通 GET 观测中清单未声明允许跨域 JS 读取。无 v2 的旧产品入口已退役。`/install.sh`、`/runtime/latest.json` 只属于 Runtime。不要用 GitHub 的 latest 自动选产品版本。
- 网关选择 GitHub 不可变产品 Release，并绑定资产名、URL、摘要和大小。payload 为被签名内容，验原始签名字节，不能重排后再验。签名信任锚由工程方配置。严格核验 target、channel、版本、来源、时间、最低系统与产品版本。404 UPDATE_RELEASE_NOT_FOUND 表示无候选。502 校验或上游问题、503 信任未配置、过期、缺签名、错误来源或网络失败都禁止把旧候选降级兜底。更新清单缓存受有效期约束。
- 网站使用 inventory.installers（由真实安装包和签名清单生成），从对应 feed.release.asset 取大小。展示目标系统、Beta、SHA-256、签名状态、升级例外和原始下载地址。清单签名不等于安装器系统签名。没有独立的永久撤销保证。更新候选到期与旧的静态下载资产是否仍存在分开。在新资料或明确撤回到来时立刻停旧推荐，清缓存并请工程确认。静态镜像不得无限期自证有效。
- 安装时，由 Home 和宿主重新核验可信候选及本地文件、判断兼容与恢复、取得用户明确同意，在安全停机后交给系统。普通退出不代表同意。官网不启动更新、不保存私钥、不重写 payload、不将分享链接当执行参数。

## 迁站检查

保留精确 origin、用户可见的语言、账户回退和合法条款。生产响应拒绝被 iframe 嵌入，设置 nosniff、HSTS、frame-ancestors none、object-src none、base-uri self。敏感账户 HTML 使用 no-store。普通页面 no-referrer，`/account/connect` 用 strict-origin 保证提交的 Origin。预览站 noindex、限制外联与表单，不能当生产注册来源。静态指纹资源可长缓存 immutable，demo/story 短于指纹资源，目录按 ETag 重验，当前公开查询观察为 60 秒。动态详情提供标题、描述、OG 图和 canonical，sitemap 跟随有效条目。检查许可后再加统计或第三方脚本。Hosted Web 的 Shell 与跨源隔离策略留给原托管方。单独交接域名、路由、Worker 绑定和生产批准后才可切流。
