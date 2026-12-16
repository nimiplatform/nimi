<!-- nimi-docs: {"authority":["rule.nimi.platform.app-ecosystem.p-napp-035a","rule.nimi.platform.app-ecosystem.p-scaf-001a"],"sources":["app-tools/bin/nimi-app.mjs","app-tools/package.json","app-tools/lib/app-scaffold.mjs","app-tools/templates/default-starter/src/main.ts","app-tools/templates/default-starter/index.html","app-tools/scripts/dev-shell.mjs"]} -->

# 收到第一条 AI 回复

默认模板已经有输入框。你只需在 Nimi Center 选好模型，发一个问题，就可以在窗口里看着回答逐渐出现。全程不用改源码，也不用把服务商密钥填进应用。

如果你希望直接用自然语言描述想法，让 AI Coding Agent 自动完成脚手架与初始功能搭建，请使用[用 AI 开发或适配 Nimi 应用 — 从零创建新应用](/zh/start/develop-with-ai#create)。下方是手工运行最小模板的完整步骤。

**先[准备开发环境](/zh/start/install)**（Node.js 24.24+、pnpm 10.34.9、兼容版本的 Nimi Home，开启开发者模式并准备好文本模型）。

已经有仓库？[接入已有项目](/zh/build/#adopt)。想直接运行完整的笔记应用？[从现成示例开始](/zh/start/hello-nimi-notes)。

## 1. 创建项目

打开交互式终端，进入一个可以新建文件夹的目录。

```bash
pnpm dlx --package=@nimiplatform/app-tools@0.17.0 nimi-app create --dir hello-nimi --carrier managed-web,web
```

向导会询问应用 ID、初始版本、显示名称、包名和作者。在本地试用时可接受建议值，也可以自行填写。核对预览内容，在 **Create this App?** 处输入 **`y`** 确认写入。（注：`create --version` 设置的是**应用自身的版本**，CLI 工具版本在 `--package` 参数中指定。）

同一个项目已经包含桌面窗口（`managed-web`）和浏览器入口（`web`）。先试桌面端。

## 2. 安装依赖并检查模板

```bash
cd hello-nimi
pnpm install
pnpm run init
pnpm run sync
pnpm run check
```

请在修改模板文件之前执行 `init`。它会添加项目指南和发布工作流。接着用 `sync` 同步工具管理的文件，`check` 会检查清单、源码和依赖。

## 3. 发出第一个问题

保持 Home 运行，在项目目录执行下面的命令。

```bash
pnpm dev
```

1. 如果按钮显示 **Set up**，点击后在 Nimi Center 中为 **Main Model**（`main`）选一个可用的文本模型。如果已经显示 **Send**，说明已选好模型。
2. 输入 **请给一场关于城市花园的讲座起一个简短标题。**
3. 点击 **Send**。回答会逐渐出现在输入框下方。看到完整回复且没有报错，就说明这次调用成功了。

**第一个应用已经可以用了。** 如果还有其他可用模型，试着从窗口边缘打开 Nimi Center 换一个模型，再问同一个问题。应用里的代码一行都不用改。

窗口没打开，先[检查 Home 和项目注册](/zh/start/troubleshooting#launch)。能选模型但发送后报错，去[检查模型是否就绪](/zh/start/troubleshooting#model)。

## 下一步

- [读默认模板源码](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)。`waitForNimiShell()` 等待界面初始化，进入有效会话后，通过 `shell.scope.client` 读取流式回复。[了解 SDK 调用](/zh/sdk/first-ai-call)。
- [做一个笔记工具](/zh/start/hello-nimi-notes)，加入中途取消、手动保存和重开后读回笔记的功能。
- 在同一个项目里[试用浏览器入口](/zh/start/connect-web-app#local)。

## Source Basis

- [`app-tools/bin/nimi-app.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/bin/nimi-app.mjs)
- [`app-tools/package.json`](https://github.com/nimiplatform/nimi/blob/main/app-tools/package.json)
- [`app-tools/lib/app-scaffold.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/lib/app-scaffold.mjs)
- [`app-tools/templates/default-starter/src/main.ts`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/src/main.ts)
- [`.nimi/spec/platform/app-ecosystem.authority.yaml`](https://github.com/nimiplatform/nimi/blob/main/.nimi/spec/platform/app-ecosystem.authority.yaml)
- [`app-tools/templates/default-starter/index.html`](https://github.com/nimiplatform/nimi/blob/main/app-tools/templates/default-starter/index.html)
- [`app-tools/scripts/dev-shell.mjs`](https://github.com/nimiplatform/nimi/blob/main/app-tools/scripts/dev-shell.mjs)
