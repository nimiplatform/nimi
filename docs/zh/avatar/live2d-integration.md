<!-- nimi-docs: {"authority":["definition.nimi.runtime.agent-participation.presentation-profile-plane","rule.nimi.runtime.agent-participation.r195"],"sources":["proto/runtime/v1/agent_presentation.proto","runtime/internal/services/runtimeagent/presentation_asset_store.go"]} -->

# 检查 Live2D 运行包

基础产品不包含 Cubism Core。请选用支持当前模型的接收应用，确认模型、编辑器与播放组件的实际使用条件。可编辑原工程需要单独保留。

## 整理运行材料

- 使用 ZIP 文件，仅放一份版本不低于 3 的 `.model3.json` 描述文件。放入它引用的 `Moc` 文件、全部贴图及相关动作、声音、表情、物理与姿态文件。
- 依赖相对于描述文件定位。每项材料在包内使用唯一的相对路径，避免绝对路径、符号链接和指向压缩包外的引用。
- 压缩包上限为 64 MiB，最多 512 个条目，展开后最多 128 MiB。描述文件上限为 2 MiB。

Runtime 检查压缩包结构与引用的材料。接收应用仍需实际加载模型、核对控制并执行动作。请在目标应用中检查眨眼、讲话、表情混合及回正。能够读取压缩包不能证明渲染成功，也不能证明具备再分发权限。

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`proto/runtime/v1/agent_presentation.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_presentation.proto)
- [`runtime/internal/services/runtimeagent/presentation_asset_store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/presentation_asset_store.go)
