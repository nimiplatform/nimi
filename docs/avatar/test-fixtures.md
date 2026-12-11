# Avatar Test Fixtures

Run the Avatar regression suite from the repository root with `pnpm --filter @nimiplatform/avatar test`. The VRM scenario tests read JSON files under `apps/avatar/test/fixtures/vrm/` to check the shape of test inputs and exercise defined presentation cases.

The fixtures cover activities such as listening and speaking, expression changes, and render context recovery. To add a case, follow the existing fixture shape and keep `scenario_id` aligned with the filename before `.mock.json`. The test inputs can describe an expected render result. Check real model rendering separately using [visual acceptance](/avatar/visual-acceptance).

## Source Basis

- [`apps/avatar/test/fixtures/vrm/vrm-listening.mock.json`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/test/fixtures/vrm/vrm-listening.mock.json)
- [`apps/avatar/src/shell/renderer/vrm/vrm-mock-scenarios.test.tsx`](https://github.com/nimiplatform/nimi/blob/main/apps/avatar/src/shell/renderer/vrm/vrm-mock-scenarios.test.tsx)
