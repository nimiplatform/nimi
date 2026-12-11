# Avatar 测试夹具

在仓库根目录运行 `pnpm --filter @nimiplatform/avatar test`，执行 Avatar 回归测试。VRM 场景测试会读取 `apps/avatar/test/fixtures/vrm/` 下的 JSON 文件，检查输入结构并覆盖指定的呈现场景。

现有夹具覆盖聆听、说话、表情变化和渲染上下文恢复等场景。新增用例时，沿用现有夹具的结构，并让 `scenario_id` 与文件名去掉 `.mock.json` 后的部分一致。需要确认真实模型的渲染效果时，请执行[视觉呈现验收](/zh/avatar/visual-acceptance)。

## Source Basis

- [`apps/avatar/test/fixtures/vrm/vrm-listening.mock.json`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/test/fixtures/vrm/vrm-listening.mock.json)
- [`apps/avatar/src/shell/renderer/vrm/vrm-mock-scenarios.test.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-mock-scenarios.test.tsx)
