# VRMA 交换动画

`.vrma` 文件主要用于动画创作、资产交换与离线检查。在当前 Avatar 产品运行环境中，活动与待机动作均由生成动作（Generated Motion）运行时驱动；应用不再维护私有的 `.vrma` preset registry，也不会通过扫描模型 `motions` 目录来自动替换待机动作。

## 创作与交换

制作与目标 VRM 人形骨骼相匹配的动画，并导出为 `@pixiv/three-vrm-animation`（共享 GLTF 加载器上注册的 `VRMAnimationLoaderPlugin`）支持的 VRM Animation 格式。请在你的创作或检查工具中核对骨骼映射、表情绑定、循环衔接以及重定向效果；具体导出参数请参阅相关工具的官方说明。

仅将 `idle_subtle.vrma` 放入模型目录，并不能改变产品中的待机表现。正式的产品路由支持完全由生成动作目录、模型能力配置文件以及安全约束共同判定，文件在目录中就位本身并不能作为功能支持的依据。

## 当前产品动作

如需接入或验证产品中的 `nod_yes`、`greet_wave` 或 `idle_subtle` 等具体路由，请走当前的[生成动作与 Sidecar](/zh/avatar/generated-motion-provider) 路径，并在真实的 Avatar 窗口中核对运行效果。

## Source Basis

- [`.nimi/spec/avatar/embodiment-surface.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/avatar/embodiment-surface.authority.yaml)
- [`apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-generated-motion-contract.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-loader.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-loader.ts)
- [`apps/avatar/src/shell/renderer/vrm/vrm-backend.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-backend.tsx)
- [`apps/avatar/src/shell/renderer/vrm/vrm-projection-adapter.ts`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-projection-adapter.ts)
