<!-- nimi-docs: {"authority":["definition.nimi.runtime.agent-participation.presentation-profile-plane","rule.nimi.runtime.agent-participation.r195"],"sources":["proto/runtime/v1/agent_presentation.proto","runtime/internal/services/runtimeagent/presentation_asset_store.go"]} -->

# 为 VRM 身体配上倾听动作

保留可编辑工程和原始模型。交付材料包括 VRM 1.0 身体与 [VRM Animation](https://github.com/vrm-c/vrm-specification/blob/master/specification/VRMC_vrm_animation-1.0/README.md) 动作文件。请仅分享有权分发的材料。接收方已经持有匹配身体时，可以单独传递动作。

## 准备文件

两个文件均使用内嵌数据的 GLB。身体扩展名为 `.vrm`，动作扩展名为 `.vrma`，媒体类型为 `model/gltf-binary`。首个倾听动作采用 LINEAR 插值，动作文件的 glTF `asset.extras` 记录关联信息。

| 字段 | 内容 |
| --- | --- |
| `bodySha256` | 原始 VRM 文件的 SHA-256，64 个小写十六进制字符 |
| `trigger` | `listening` |
| `end` | `return` |

眨眼表情使用对应节点的 X 轴平移。脊柱和头部使用局部旋转，注视使用 LookAt 节点。片段结束时让相关控制回正。若原动作使用 STEP，请在支持它的工具中保留，或明确转换并检查结果。

## 在接收应用中核对

1. 检查角色的眼骨、脊柱及表情实际绑定。留意笑容是否削弱眨眼和口型。
2. 在同一身体上播放修改前后的动作。核对指定眨眼的闭合停顿、另一次眨眼与实际注视落点。减小前倾可能需要调整头部或眼球。
3. 触发接收应用的倾听状态，然后打断。确认应用释放临时姿态。独立预览无法验证这一触发过程。
4. 为伙伴选定完整作品。即使身体不变，只换动作也会改变作品修订。恢复上件作品时必须能读取完整依赖，声音和背景等独立设置保持不变。

## Source Basis

- [`.nimi/spec/runtime/agent-participation.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/runtime/agent-participation.authority.yaml)
- [`proto/runtime/v1/agent_presentation.proto`](https://github.com/nimiplatform/nimi/blob/main/proto/runtime/v1/agent_presentation.proto)
- [`runtime/internal/services/runtimeagent/presentation_asset_store.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/services/runtimeagent/presentation_asset_store.go)
