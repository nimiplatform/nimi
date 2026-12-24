# Security

Report a vulnerability privately through [Nimi security advisories](https://github.com/nimiplatform/nimi/security/advisories/new). Include the affected version, permission mode and the step that led to the issue. Remove private workspace content from logs.

## For contributors

- Do not store Realm credentials or app-owned bearer credentials in this repository.
- Use the [App Shell session](src/shell/workbench-target-adapter.ts) and its scoped SDK client for platform access.
- Treat the App Access domain declaration as registration input, never operation authority.
