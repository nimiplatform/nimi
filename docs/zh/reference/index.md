<!-- nimi-docs: {"authority":["rule.nimi.platform.core-protocol.p-arch-001a","rule.nimi.platform.app-ecosystem.p-scaf-004"],"sources":["app-tools/README.md","config/platform-canonical-capability-catalog.yaml","runtime/internal/localappop/contract.go"]} -->

# 开发者参考

以笔记应用为例，生成摘要、保存草稿和发布待办各有不同的要求。按正在做的改动或遇到的问题查找。

## 准备修改应用

| 要做什么 | 查哪里 |
| --- | --- |
| 增加桌面或网页版本、设定存储策略、配置 Storefront v2 商店页或 `pc-app-tunnel` 隧道路由 | [`nimi.app.yaml` v2 字段与示例](/zh/reference/manifest) |
| 给某项功能选用模型能力 | [能力 ID、输入输出与执行方式](/zh/reference/capabilities) |
| 确认应用可以读取、调用或分享哪些内容 | [App 权限、基础操作与远程审批](/zh/reference/app-access) |
| 初始化项目、运行检查或打包 | [`nimi-app` 命令与 Vite 选项](/zh/reference/cli) |

## 判断运行结果

| 遇到了什么 | 查哪里 |
| --- | --- |
| 请求失败或连接中断 | [根据 `reasonCode` 和 `actionHint` 决定下一步](/zh/reference/error-ownership) |
| 任务已提交或请求过停止，结果还不明确 | [任务状态、`stopOutcome` 与 Runtime 健康状态](/zh/reference/state-machines) |
| 不熟悉某个字段或标识 | [应用、模型、Agent 与世界术语表](/zh/reference/glossary) |

参与 Nimi 主仓开发时，可查阅 [Nimi Coding](/zh/nimicoding/) 及其 [CLI 命令参考](/zh/nimicoding/cli-reference)。

## Source Basis

- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/README.md`](https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md)
- [`config/platform-canonical-capability-catalog.yaml`](https://github.com/nimiplatform/nimi/blob/main/config/platform-canonical-capability-catalog.yaml)
- [`runtime/internal/localappop/contract.go`](https://github.com/nimiplatform/nimi/blob/main/runtime/internal/localappop/contract.go)
