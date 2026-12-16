<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/package.json","examples/apps/hello-nimi-app/nimi.app.yaml","examples/apps/hello-nimi-app/index.html","examples/apps/hello-nimi-app/src/notes-store.ts","examples/apps/hello-nimi-app/src/main.ts","sdks/typescript/core/ai/config-selection.ts","examples/apps/hello-nimi-app/package.json"]} -->

# Hello Nimi 笔记：生成摘要并保存

运行一款能总结短笔记的应用。试着中途取消一次，再保存一份完整摘要，重开应用看看结果还在不在。

## 运行现成示例

按[开发环境指南](/zh/start/install)准备好 Home、模型和开发工具。将 [`examples/apps/hello-nimi-app/`](https://github.com/nimiplatform/nimi/tree/main/examples/apps/hello-nimi-app) 获取到 Nimi 主仓之外的独立文件夹（直接下载该目录或从浅克隆中复制），在该目录打开终端。因为示例已包含定制代码，使用 `init --adopt` 即可保留原有文件。

```bash
pnpm install
pnpm exec nimi-app init --adopt
pnpm run sync
pnpm run check
pnpm run build
pnpm dev
```

若 `init --adopt` 补充了缺失的开发依赖，在 `pnpm run sync` 前再执行一次 `pnpm install`。如果你已经[创建了自己的项目](/zh/start/create-an-app)，可以留着它，单独运行这份示例。

## 试着保存一条笔记

1. 点击 **Choose Model** 或顶部的模型选择按钮，在 Nimi Center 中为 **Note Summarizer**（`main`）选择兼容的文本模型。选择云端模型时，服务商会收到笔记内容，生成可能产生费用。
2. 粘贴 **周五去图书馆。小周负责订会议室。每人带三张草图。** 点击 **Summarize**，观察 **Streaming Summary** 中逐步出现的文字。
3. 等生成结束后点击 **Save Note**。在 **Saved Notes** 里找到刚才的笔记，关闭应用，用同一账号重开同一项目。原文和摘要应当都还在。
4. 再生成一次，趁文字还在输出时点击 **Cancel**。已保存列表应保持原样。如果模型因长度限制只输出了部分摘要，应用会显示提示，**Save Note** 仍不可用。

## 把这项功能用到自己的编辑器里

[示例清单](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)给摘要功能声明了一个文本模型槽位 `main`，并使用应用私有存储。借鉴这些配置时，保留你自己的应用 ID、脚本和开发端口。

- [`index.html`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/index.html) 只挂载一次 `<nimi-shell>`，按需用 `<nimi-model-pill slot-id="main">` 提供选模型的快捷入口。
- 在 [`src/notes-store.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/notes-store.ts) 的 `streamNoteSummary` 中试着把提示词改成“每行列出一条待办”。不用改模型选择逻辑。存储部分只有在记录不存在时才初始化空列表，避免读取失败后意外覆盖已有笔记。
- 从 [`src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/main.ts) 追踪 **Save Note** 的状态。只有摘要完整且非空时，用户才能将它写入 `notes/saved.json`。取消、切换账号或失去访问权后，旧请求的结果也不会覆盖眼前的笔记。

改完后重新执行 `pnpm run check` 和 `pnpm run build`，再试一次保存和取消。还可以了解[私有存储与访问权限](/zh/build/storage-and-access)，或[在浏览器中运行这个应用](/zh/start/connect-web-app#local)。

## Source Basis

- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`examples/apps/hello-nimi-app/nimi.app.yaml`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/nimi.app.yaml)
- [`examples/apps/hello-nimi-app/index.html`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/index.html)
- [`examples/apps/hello-nimi-app/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/main.ts)
- [`examples/apps/hello-nimi-app/src/notes-store.ts`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/src/notes-store.ts)
- [`sdks/typescript/core/ai/config-selection.ts`](https://github.com/nimiplatform/nimi/blob/main/sdks/typescript/core/ai/config-selection.ts)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`examples/apps/hello-nimi-app/package.json`](https://github.com/nimiplatform/nimi/blob/main/examples/apps/hello-nimi-app/package.json)
