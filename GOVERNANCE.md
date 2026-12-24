# Governance

Use [Contributing](CONTRIBUTING.md) to propose a change to Nimi. For a new independent app, keep your own repository and follow the [Registry review process](https://github.com/nimiplatform/nimi-app-registry). A change to the platform and the publication of an app have separate reviewers and release paths.

If Nimi maintains a fork of your project, see [Open source adaptations](OPEN_SOURCE_ADAPTATIONS.md) for maintenance, independent publication and removal. You can contact [ecosystem@nimi.ai](mailto:ecosystem@nimi.ai) privately.

## Roles

- **Contributors** propose changes in issues and pull requests.
- **Reviewers** check the implementation, contracts, tests and documentation.
- **Maintainers** approve architecture changes, releases and updates to the product contracts.

## Decision Rules

1. Contract-first: changes touching module boundaries (`runtime`, `nimi-cognition`, `sdks`, `packages`, `kit`, `app-tools`, `apps`, `proto`, `.nimi/spec`) must update canonical authority specs first.
2. No-legacy by default: pre-1.0 contract transitions should hard-cut to the final contract rather than carrying unowned compatibility aliases, unless blocked by an explicit external dependency.
3. Fail-fast over fallback: hidden path guessing and compatibility aliases are rejected.
4. Security-sensitive domains require stricter review and explicit verification notes.

## Pull Request Requirements

1. Include scope, risk, validation commands, and rollback notes.
2. Pass required CI gates before merge.
3. Include spec updates when behavior or contract changes.
4. Breaking changes must state migration path clearly.

## Release Governance

1. Release pipelines must be reproducible in CI.
2. Supply-chain and verification artifacts (checksums, npm provenance, SBOMs, and release signatures) must match the declared release-channel policy and be verifiable, with any channel-specific exceptions (such as unsigned Windows Public Beta installers prior to Stable Authenticode signing) disclosed in [SECURITY.md](SECURITY.md#signed-artifact-verification).
3. Tag-based and CI-orchestrated releases are the source of truth; ad-hoc local manual releases are not accepted.

## Security Process

1. Do not disclose vulnerabilities publicly before maintainer triage.
2. Use GitHub Security Advisories for private disclosure and coordinated fixes.
3. Security fixes should include regression tests and reason-code level auditability when applicable.

## Community Conduct

Project conduct and contribution process are governed by:

1. [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
2. [CONTRIBUTING.md](CONTRIBUTING.md)
3. [SECURITY.md](SECURITY.md)
4. [DCO](DCO)
