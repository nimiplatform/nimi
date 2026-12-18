<!-- nimi-docs: {"authority":["rule.nimi.platform.product-lifecycle.p-pkgrel-009","rule.nimi.runtime.agent-participation.r195","rule.nimi.runtime.agent-participation.r196"],"sources":["app-tools/lib/app-manifest-v2.mjs","sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts"]} -->

# 在桌面展示伙伴

不安装桌面形象应用，也可以在 Home 和织羽中继续对话。开发独立接收应用时，请配套使用同一开发版本的 Home、Runtime 和 SDK。公开的 0.3.0 安装包包含早期内置 Avatar，不提供这里介绍的独立接收接口。

## 选择接收应用

默认应用用于今后的展示请求。为特定伙伴选择应用时，优先使用该伙伴的设置。仅本次选择不会改动这两项偏好。分享前请核对接收应用、来源和材料范围。停止展示可阻止后续读取，已经交付的文件无法收回。

接收应用可自行绘制角色，也可加载支持的作品。参阅 [VRM 身体与倾听动作](/zh/avatar/vrm-motion-authoring)和 [Live2D 依赖检查](/zh/avatar/live2d-integration)。

## 接入只展示的应用

在 `nimi.app.yaml` 中声明实际支持的格式。如果应用需要读取 VRM 身体和配套动作，在清单中加入以下字段。

```yaml
app_access:
  - agent.embodiment
embodiment_formats: [vrm, vrma]
```

在桌面端受保护会话中使用 `client.embodiment.receive`。展示 ID 只适用于本次展示关系。

1. 查询待接收请求。准备时只读取指定材料，核对依赖，静默加载角色。无法执行的作品应明确拒绝。
2. 请求激活。Runtime 再次核对接收应用、会话、目标与作品。启动窗口和解码文件都不能证明展示已经生效。
3. 指定伙伴实际出现后才确认可见。根据返回的播放资格决定是否播报。上一实例尚未确认停声时，保持静默。
4. 隐藏窗口或本地静音时，立即停止对应媒体并上报状态。退出时释放本次展示。撤权后丢弃旧会话句柄。

只展示的权限不允许发送消息、枚举无关伙伴或更改配置。需要交互时，应按实际功能单独申请权限。

## 控制播放

安静偏好跟随本机当前账号下的指定伙伴。隐藏、窗口静音和设备暂停仅影响当前实例。单独设置声音不会自动请求合成。自动播报归属回复提交时符合条件的接收方，切换应用后丢弃迟到音频。手动朗读归发起界面，实时通话音频归对应会话。

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`.nimi/spec/platform/product-lifecycle.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/product-lifecycle.authority.yaml)
- [`app-tools/lib/app-manifest-v2.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-manifest-v2.mjs)
- [`sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/app/local-app-runtime-platform-embodiment.ts)
