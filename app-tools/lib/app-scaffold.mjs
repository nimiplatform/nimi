// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-009b
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { assertProjectOutputPath } from './app-project-files.mjs';
import path from 'node:path';
import appToolsPackage from '../package.json' with { type: 'json' };
import YAML from 'yaml';
import { normalizeAppAccessItems } from './app-access-declaration.mjs';
import { validateAppScaffoldNpmRegistryVersion } from './app-dependency-combinations.mjs';
import { isAppId } from './app-identifiers.mjs';
import { lifecycleSkillFiles } from './app-lifecycle-guidance.mjs';
import {
  APP_AUTHOR_DECLARATION_FIELDS,
  DEFAULT_BUILD_OUTPUT_DIR,
  MANIFEST_SCHEMA_VERSION,
  SEMVER_PATTERN,
  SUPPORTED_CARRIERS,
  parseAppManifestV2,
} from './app-manifest-v2.mjs';
import { loadDefaultStarterSource, readDefaultStarterSourceFile } from './app-scaffold-default-source.mjs';
import {
  SUPPORTED_APP_SCAFFOLD_PROFILES,
  buildDefaultStarterFiles,
} from './app-scaffold-profiles.mjs';
import { webDevelopmentInput } from './web-scaffold.mjs';

export { SUPPORTED_APP_SCAFFOLD_PROFILES };

const DEFAULT_APP_ID = 'my.nimi-app';
const DEFAULT_APP_TITLE = 'My Nimi App';
const DEFAULT_APP_VERSION = '0.1.0';

export const SCAFFOLD_LOCK_VERSION = 5;
export const SCAFFOLD_VERSION = '2026-12-07.app-shell-v2';
export const SCAFFOLD_STATE_DIR = '.nimi/app-scaffold';
export const SCAFFOLD_LOCK_PATH = `${SCAFFOLD_STATE_DIR}/lock.json`;
export const SCAFFOLD_RETIRED_INTENT_PATH = `${SCAFFOLD_STATE_DIR}/intent.json`;
export const SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH = 'licenses/nimi-app-template.txt';
export const SCAFFOLD_APP_OWNED_HANDOVER_PATHS = Object.freeze(['LICENSE', 'README.md', 'SECURITY.md', 'vite.config.ts', '.gitignore']);
export const SUPPORTED_DESKTOP_CARRIERS = Object.freeze(['managed-web', 'native']);

const LOCKFILE_POLICY = 'author-install-generates-lockfile';
const TEMPLATE_LICENSE_COPYRIGHT_LINE = /^Copyright \(c\) (\d{4}) \S.*$/gmu;
const TEMPLATE_LICENSE_NOTICE_HEADER = [
  'Nimi App template notice',
  '',
  'This project was created from the Nimi App template in @nimiplatform/app-tools.',
  'Portions that come from the template are provided under the license below.',
  "The App's own license is the LICENSE file at the project root.",
  '',
  '',
].join('\n');

const GENERATED_GITIGNORE = [
  'node_modules/',
  'dist/',
  'dist-web/',
  'dist-mobile/',
  'dist-electron/',
  'dist-electron-package/',
  '.env.local',
  '.env.*.local',
  '.nimi/local/',
  '.turbo/',
  '.vite/',
  '.DS_Store',
  '',
].join('\n');

export const MANAGED_RELEASE_WORKFLOW_HEADER = '# Managed by @nimiplatform/app-tools. Do not edit manually.';

const BUILD_CONFIG = '.github/nimi-app-build.json';

function readBuildConfig(targetDir) {
  if (!targetDir) return null;
  const file = path.join(targetDir, BUILD_CONFIG);
  assertProjectOutputPath(targetDir, file);
  if (!existsSync(file)) return null;
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch (cause) {
    throw new Error(`Invalid ${BUILD_CONFIG}: expected JSON`, { cause });
  }
  const repository = config?.repository;
  const workflow = config?.macos_workflow;
  const repoPattern = /^([A-Za-z0-9][A-Za-z0-9-]*)\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u;
  const workflowPattern = /^([A-Za-z0-9][A-Za-z0-9-]*)\/(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@[0-9a-f]{40}$/u;
  if (typeof repository !== 'string' || typeof workflow !== 'string'
    || Object.keys(config).length !== 2 || !repoPattern.test(repository) || !workflowPattern.test(workflow)
    || repository.split('/')[0].toLowerCase() !== workflow.split('/')[0].toLowerCase()) {
    throw new Error(`Invalid ${BUILD_CONFIG}: expected only repository (owner/repo) and macos_workflow (same owner, path and full commit SHA)`);
  }
  return config;
}

const releaseWorkflow = (config) => [
  MANAGED_RELEASE_WORKFLOW_HEADER,
  'name: nimi-app-release',
  'on:',
  '  pull_request:',
  '  push:',
  '    tags:',
  "      - 'v*'",
  ...(config ? [
    '  workflow_dispatch:',
    '    inputs:',
    '      macos_runner:',
    '        description: macOS build route (an offline dedicated runner will wait)',
    '        type: choice',
    '        default: dedicated',
    '        options: [dedicated, hosted]',
  ] : ['  workflow_dispatch: {}']),
  'permissions:',
  '  contents: read',
  'jobs:',
  '  prepare:',
  '    runs-on: ubuntu-latest',
  '    outputs:',
  '      targets: ${{ steps.targets.outputs.targets }}',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          fetch-depth: 0',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  '        with:',
  "          node-version: '>=24.24.0 <25.0.0'",
  '          check-latest: true',
  '          package-manager-cache: false',
  '      - run: corepack enable',
  '      - run: pnpm install --frozen-lockfile',
  '      - run: pnpm exec nimi-app sync',
  '      - run: test -z "$(git status --porcelain)"',
  '      - run: pnpm exec nimi-app check --json > .nimi-targets.json',
  '      - name: Require tag/version lockstep',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        run: node -e "const p=require(\'./package.json\'); if (process.env.GITHUB_REF_NAME !== (\'v\' + p.version)) throw new Error(\'tag_version_mismatch\')"',
  '      - name: Require annotated tag bound to this commit',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        shell: bash',
  '        run: |',
  '          test "$(git cat-file -t "refs/tags/$GITHUB_REF_NAME")" = tag',
  '          test "$(git rev-parse "refs/tags/$GITHUB_REF_NAME^{}")" = "$GITHUB_SHA"',
  '      - name: Require tagged commit on canonical default branch',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        env:',
  '          NIMI_APP_CANONICAL_BRANCH: ${{ github.event.repository.default_branch }}',
  '        shell: bash',
  '        run: |',
  '          test -n "$NIMI_APP_CANONICAL_BRANCH"',
  '          git fetch --no-tags origin "refs/heads/$NIMI_APP_CANONICAL_BRANCH:refs/remotes/origin/$NIMI_APP_CANONICAL_BRANCH"',
  '          git merge-base --is-ancestor "$GITHUB_SHA" "refs/remotes/origin/$NIMI_APP_CANONICAL_BRANCH"',
  '      - name: Run production release preflight',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        run: pnpm exec nimi-app check --production',
  '      - id: targets',
  '        shell: bash',
  '        run: |',
  '          targets=$(jq -ce .targets .nimi-targets.json)',
  '          echo "targets=$targets" >> "$GITHUB_OUTPUT"',
  '  policy:',
  '    needs: prepare',
  '    runs-on: ubuntu-latest',
  '    permissions: {}',
  '    outputs:',
  '      matrix: ${{ steps.matrix.outputs.matrix }}',
  ...(config ? [
    '      has_hosted: ${{ steps.matrix.outputs.has_hosted }}',
    '      dedicated: ${{ steps.matrix.outputs.dedicated }}',
  ] : []),
  '    steps:',
  '      - name: Require protected tags and immutable releases',
  '        id: protection',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        env:',
  '          GH_TOKEN: ${{ secrets.NIMI_REPOSITORY_ADMIN_TOKEN }}',
  '        shell: node {0}',
  '        run: |',
  '          const { execFileSync } = require("node:child_process");',
  '          const { appendFileSync } = require("node:fs");',
  '          const env = process.env;',
  '          const fail = (title, lines) => {',
  '            console.log(`::error title=${title}::${lines[0]}`);',
  '            for (const line of lines.slice(1)) console.log(line);',
  '            process.exit(1);',
  '          };',
  '          if (!env.GH_TOKEN) {',
  '            fail("Missing release setup", [',
  '              "Add the repository Actions secret NIMI_REPOSITORY_ADMIN_TOKEN before publishing.",',
  '              "Create a fine-grained personal access token at https://github.com/settings/personal-access-tokens/new",',
  '              `Select the repository owner and only ${env.GITHUB_REPOSITORY}. Grant repository Administration: Read-only.`,',
  '              `Save its value as NIMI_REPOSITORY_ADMIN_TOKEN at https://github.com/${env.GITHUB_REPOSITORY}/settings/secrets/actions`,',
  '              "See Publishing on GitHub in the App Tools README.",',
  '              "Then open this Actions run and choose Re-run failed jobs. Keep the existing tag.",',
  '            ]);',
  '          }',
  '          const repo = env.GITHUB_REPOSITORY || "";',
  '          const tag = env.GITHUB_REF_NAME || "";',
  '          if (!/^[A-Za-z0-9][A-Za-z0-9-]*\\/(?!\\.{1,2}$)[A-Za-z0-9_.-]+$/.test(repo)',
  '              || !/^v[^\\x00-\\x1f\\x7f/\\s]+$/.test(tag) || env.GITHUB_REF !== `refs/tags/${tag}`) {',
  '            fail("Release settings inaccessible", ["Unexpected repository or version tag reference."]);',
  '          }',
  '          const api = (endpoint, extra = []) => {',
  '            try {',
  '              return JSON.parse(execFileSync("gh", ["api", ...extra, endpoint], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));',
  '            } catch {',
  '              fail("Release settings inaccessible", [',
  '                "Check token expiration, repository selection, Administration: Read-only, and any required organization approval.",',
  '              ]);',
  '            }',
  '          };',
  '          const immutable = api(`repos/${repo}/immutable-releases`);',
  '          if (immutable?.enabled !== true) {',
  '            fail("Immutable releases required", [',
  '              "Enable release immutability in repository Settings > General > Releases, then re-run failed jobs.",',
  '            ]);',
  '          }',
  '          const pages = api(`repos/${repo}/rulesets?includes_parents=true&per_page=100`, ["--paginate", "--slurp"]);',
  '          if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) {',
  '            fail("Release settings inaccessible", [',
  '              "Check token expiration, repository selection, Administration: Read-only, and any required organization approval.",',
  '            ]);',
  '          }',
  '          const matchTag = (pattern, value, onUnsupported) => {',
  '            if (pattern === "~ALL") return true;',
  '            if (typeof pattern !== "string" || !pattern.startsWith("refs/tags/") || /[{}()]|\\[\\[:/u.test(pattern)) return onUnsupported;',
  '            let suffix = pattern.slice("refs/tags/".length);',
  '            while (suffix.startsWith("**/")) suffix = suffix.slice(3);',
  '            const literal = text => text.replace(/[\\\\^$.*+?()[\\]{}|/]/gu, "\\\\$&");',
  '            let expr = "^";',
  '            for (let i = 0; i < suffix.length; i += 1) {',
  '              const ch = suffix[i];',
  '              if (ch === "\\\\") {',
  '                if (++i === suffix.length) return onUnsupported;',
  '                expr += literal(suffix[i]);',
  '              } else if (ch === "*") expr += "[^/]*";',
  '              else if (ch === "?") expr += "[^/]";',
  '              else if (ch === "[") {',
  '                let j = i + 1;',
  '                const negated = suffix[j] === "!" || suffix[j] === "^";',
  '                if (negated) j += 1;',
  '                let members = "";',
  '                if (suffix[j] === "]") { members += "\\\\]"; j += 1; }',
  '                for (; j < suffix.length && suffix[j] !== "]"; j += 1) {',
  '                  const member = suffix[j];',
  '                  if (member === "\\\\") {',
  '                    if (++j === suffix.length) return onUnsupported;',
  '                    const escaped = suffix[j];',
  '                    members += ["\\\\", "]", "[", "^", "-"].includes(escaped) ? `\\\\${escaped}` : escaped;',
  '                  } else members += member === "^" || member === "[" ? `\\\\${member}` : member;',
  '                }',
  '                if (!members || suffix[j] !== "]") return onUnsupported;',
  '                expr += `[${negated ? "^" : ""}${members}]`;',
  '                i = j;',
  '              } else expr += literal(ch);',
  '            }',
  '            try { return new RegExp(`${expr}$`, "u").test(value); }',
  '            catch { return onUnsupported; }',
  '          };',
  '          let protectedTag = false;',
  '          for (const summary of pages.flat()) {',
  '            if (summary?.target !== "tag" || summary?.enforcement !== "active") continue;',
  '            if (!Number.isSafeInteger(summary.id) || summary.id <= 0) {',
  '              fail("Release settings inaccessible", ["Invalid repository ruleset identifier."]);',
  '            }',
  '            const ruleset = api(`repos/${repo}/rulesets/${summary.id}`);',
  '            if (ruleset?.target !== "tag" || ruleset?.enforcement !== "active") continue;',
  '            const rawIncludes = ruleset.conditions?.ref_name?.include;',
  '            const rawExcludes = ruleset.conditions?.ref_name?.exclude;',
  '            if (!Array.isArray(rawIncludes) || (rawExcludes !== undefined && rawExcludes !== null && !Array.isArray(rawExcludes))) continue;',
  '            const excludes = rawExcludes || [];',
  '            if (excludes.some(pattern => matchTag(pattern, tag, true))) continue;',
  '            const included = rawIncludes.some(pattern => matchTag(pattern, tag, false));',
  '            const rules = new Set((Array.isArray(ruleset.rules) ? ruleset.rules : []).map(rule => rule?.type));',
  '            if (included && rules.has("update") && rules.has("deletion")) {',
  '              protectedTag = true;',
  '              break;',
  '            }',
  '          }',
  '          if (!protectedTag) {',
  '            fail("Version tag protection required", [',
  '              "Create an active tag ruleset for v* with Restrict updates and Restrict deletions in repository Settings > Rules > Rulesets.",',
  '              "After saving the ruleset, re-run failed jobs. Do not move or replace the existing tag.",',
  '            ]);',
  '          }',
  '          appendFileSync(env.GITHUB_OUTPUT, `verified=true\\nimmutable=true\\nref=refs/tags/${tag}\\n`);',
  '      - name: Resolve declared target matrix',
  '        id: matrix',
  '        env:',
  '          DECLARED_TARGETS: ${{ needs.prepare.outputs.targets }}',
  '          TAG_PROTECTION_VERIFIED: ${{ steps.protection.outputs.verified }}',
  '          IMMUTABLE_RELEASES_VERIFIED: ${{ steps.protection.outputs.immutable }}',
  '          TAG_PROTECTION_REF: ${{ steps.protection.outputs.ref }}',
  ...(config ? [
    `          CONFIGURED_REPOSITORY: '${config.repository}'`,
    '          MACOS_RUNNER: ${{ inputs.macos_runner }}',
  ] : []),
  '        shell: node {0}',
  '        run: |',
  '          const { appendFileSync } = require("node:fs");',
  '          const env = process.env;',
  '          const runners = new Map([["desktop-universal", "ubuntu-latest"], ["windows-x86_64", "windows-latest"], ["macos-aarch64", "macos-15"]]);',
  '          const declared = JSON.parse(env.DECLARED_TARGETS);',
  '          if (!Array.isArray(declared) || new Set(declared).size !== declared.length) throw Error("Invalid target list");',
  '          const targets = declared.filter(target => target !== "web");',
  '          if (!targets.length || targets.some(target => !runners.has(target))) throw Error("Missing or unsupported desktop target");',
  '          const tag = env.GITHUB_EVENT_NAME === "push" && /^refs\\/tags\\/v[^\\x00-\\x1f\\x7f/\\s]+$/.test(env.GITHUB_REF || "");',
  '          if (tag && (env.GITHUB_REF_TYPE !== "tag"',
  '              || env.TAG_PROTECTION_VERIFIED !== "true"',
  '              || env.IMMUTABLE_RELEASES_VERIFIED !== "true"',
  '              || env.TAG_PROTECTION_REF !== env.GITHUB_REF)) {',
  '            throw Error("Release tag requires verified tag protection and immutable releases");',
  '          }',
  ...(config ? [
    '          const sameRepo = env.GITHUB_REPOSITORY.toLowerCase() === env.CONFIGURED_REPOSITORY.toLowerCase();',
    '          const dispatch = env.GITHUB_EVENT_NAME === "workflow_dispatch";',
    '          if (dispatch && !["dedicated", "hosted"].includes(env.MACOS_RUNNER)) throw Error("Unknown macOS runner choice");',
    '          const dedicated = sameRepo && targets.includes("macos-aarch64") && (tag || (dispatch && env.MACOS_RUNNER === "dedicated"));',
    '          const hosted = targets.filter(target => !dedicated || target !== "macos-aarch64");',
    '          appendFileSync(env.GITHUB_OUTPUT, `has_hosted=${hosted.length > 0}\\ndedicated=${dedicated}\\n`);',
    '          const include = hosted.map(target => ({ target, runner: runners.get(target) }));',
  ] : [
    '          const include = targets.map(target => ({ target, runner: runners.get(target) }));',
  ]),
  '          appendFileSync(env.GITHUB_OUTPUT, `matrix=${JSON.stringify({ include })}\\n`);',
  ...(config ? [
    '  build-macos:',
    '    needs: policy',
    "    if: needs.policy.outputs.dedicated == 'true'",
    '    permissions:',
    '      contents: read',
    `    uses: ${config.macos_workflow}`,
  ] : []),
  '  build-target:',
  '    needs: policy',
  ...(config ? ["    if: needs.policy.outputs.has_hosted == 'true'"] : []),
  '    outputs:',
  ...['desktop-universal', 'windows-x86_64', 'macos-aarch64'].map((target) =>
    `      ${target}: \${{ matrix.target == '${target}' && steps.upload.outputs.artifact-id || '' }}`),
  '    runs-on: ${{ matrix.runner }}',
  '    permissions:',
  '      contents: read',
  '    strategy:',
  '      fail-fast: false',
  '      matrix: ${{ fromJSON(needs.policy.outputs.matrix) }}',
  '    steps:',
  '      - name: Record Apple Silicon build environment',
  "        if: matrix.target == 'macos-aarch64'",
  '        env:',
  '          BUILD_ENVIRONMENT: ${{ runner.environment }}',
  '        shell: bash',
  '        run: |',
  '          test "$(uname -m)" = arm64',
  '          echo "$BUILD_ENVIRONMENT $(uname -m) macOS $(sw_vers -productVersion)" >> "$GITHUB_STEP_SUMMARY"',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  '        with:',
  "          node-version: '>=24.24.0 <25.0.0'",
  '          check-latest: true',
  '          package-manager-cache: false',
  '      - name: Locate the native Go workspace or module',
  '        id: native_go',
  "        if: matrix.target == 'macos-aarch64' || matrix.target == 'windows-x86_64'",
  '        shell: node {0}',
  '        run: |',
  '          const { execFileSync } = require("node:child_process");',
  '          const { appendFileSync, readFileSync } = require("node:fs");',
  '          const files = execFileSync("git", ["ls-files", "-z", "--", "go.work", "go.mod", ":(glob)*/go.mod"], { encoding: "utf8" }).split("\\0").filter(Boolean);',
  '          // A root workspace or module takes precedence. Never guess between sibling modules.',
  '          const file = ["go.work", "go.mod"].find(name => files.includes(name)) ?? (files.length === 1 ? files[0] : null);',
  '          if (!file || /[\\r\\n]/.test(file)) process.exit(0);',
  '          if (!/^(?:go |toolchain go)1\\.\\d+(?:\\.\\d+)?(?:\\s|$)/m.test(readFileSync(file, "utf8"))) process.exit(0);',
  '          appendFileSync(process.env.GITHUB_OUTPUT, `file=${file}\\ntoolchain=${process.env.GOTOOLCHAIN ?? ""}\\n`);',
  '      - uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0',
  "        if: steps.native_go.outputs.file != ''",
  '        with:',
  '          go-version-file: ${{ steps.native_go.outputs.file }}',
  '          cache: false',
  '      - name: Restore App toolchain selection after setup-go sets GOTOOLCHAIN=local',
  "        if: steps.native_go.outputs.file != ''",
  '        env:',
  '          ORIGINAL_GOTOOLCHAIN: ${{ steps.native_go.outputs.toolchain }}',
  '        shell: bash',
  '        run: echo "GOTOOLCHAIN=$ORIGINAL_GOTOOLCHAIN" >> "$GITHUB_ENV"',
  '      - run: corepack enable',
  '      - run: pnpm install --frozen-lockfile',
  '      - name: Test declared target',
  '        run: pnpm exec nimi-app test',
  '      - name: Build development target',
  "        if: github.event_name != 'push' || github.ref_type != 'tag'",
  '        env:',
  '          NIMI_APP_TARGET: ${{ matrix.target }}',
  '        shell: pwsh',
  '        run: pnpm exec nimi-app build --target $env:NIMI_APP_TARGET',
  '      - name: Build production target',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        env:',
  '          NIMI_APP_TARGET: ${{ matrix.target }}',
  '          NIMI_APP_PRODUCTION: true',
  '        shell: pwsh',
  '        run: pnpm exec nimi-app build --target $env:NIMI_APP_TARGET --production',
  '      - name: Require build to preserve the tracked source tree',
  '        shell: bash',
  '        run: test -z "$(git status --porcelain)"',
  '      - name: Pack development target',
  "        if: github.event_name != 'push' || github.ref_type != 'tag'",
  '        env:',
  '          NIMI_APP_TARGET: ${{ matrix.target }}',
  '        shell: pwsh',
  '        run: pnpm exec nimi-app pack --target $env:NIMI_APP_TARGET',
  '      - name: Verify native trust and pack production target',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        env:',
  '          NIMI_APP_TARGET: ${{ matrix.target }}',
  '        shell: pwsh',
  '        run: pnpm exec nimi-app pack --target $env:NIMI_APP_TARGET --production',
  '      - id: upload',
  '        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1',
  '        with:',
  '          name: nimi-app-${{ matrix.target }}',
  '          path: |',
  '            dist/nimi-app/*.nimiapp',
  '            dist/nimi-app/*.target.json',
  '            dist/nimi-app/*.app-info.json',
  '          if-no-files-found: error',
  '  artifacts:',
  config ? '    needs: [policy, build-target, build-macos]' : '    needs: [policy, build-target]',
  ...(config ? ["    if: ${{ !cancelled() && needs.policy.result == 'success' }}"] : []),
  '    runs-on: ubuntu-latest',
  '    permissions: {}',
  '    outputs:',
  '      matrix: ${{ steps.bind.outputs.matrix }}',
  '      ids: ${{ steps.bind.outputs.ids }}',
  '    steps:',
  '      - name: Bind each target to its build job upload',
  '        id: bind',
  '        env:',
  '          HOSTED: ${{ needs.policy.outputs.matrix }}',
  '          HOSTED_IDS: ${{ toJSON(needs.build-target.outputs) }}',
  '          HOSTED_RESULT: ${{ needs.build-target.result }}',
  ...(config ? [
    '          DEDICATED: ${{ needs.policy.outputs.dedicated }}',
    '          MACOS_ID: ${{ needs.build-macos.outputs.artifact_id }}',
    '          MACOS_RESULT: ${{ needs.build-macos.result }}',
  ] : []),
  '        shell: node {0}',
  '        run: |',
  '          const { appendFileSync } = require("node:fs");',
  '          const env = process.env;',
  '          const hosted = JSON.parse(env.HOSTED).include;',
  '          if (env.HOSTED_RESULT !== (hosted.length ? "success" : "skipped")) throw Error("Hosted build incomplete");',
  '          const ids = JSON.parse(env.HOSTED_IDS || "{}") || {};',
  '          const include = hosted.map(({ target }) => ({ target, id: ids[target] }));',
  ...(config ? [
    '          const dedicated = env.DEDICATED === "true";',
    '          if (env.MACOS_RESULT !== (dedicated ? "success" : "skipped")) throw Error("Dedicated build incomplete");',
    '          if (dedicated) include.push({ target: "macos-aarch64", id: env.MACOS_ID });',
  ] : []),
  '          const uploads = include.map(entry => entry.id);',
  '          if (!uploads.length || uploads.some(id => !/^[1-9][0-9]*$/.test(id)) || new Set(uploads).size !== uploads.length) throw Error("Missing or duplicate upload ID");',
  '          appendFileSync(env.GITHUB_OUTPUT, `matrix=${JSON.stringify({ include })}\\nids=${uploads.join(",")}\\n`);',
  '  attest-target:',
  "    if: ${{ !cancelled() && needs.artifacts.result == 'success' && github.event_name == 'push' && github.ref_type == 'tag' }}",
  '    needs: artifacts',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: read',
  '      id-token: write',
  '      attestations: write',
  '      artifact-metadata: write',
  '    strategy:',
  '      fail-fast: false',
  '      matrix: ${{ fromJSON(needs.artifacts.outputs.matrix) }}',
  '    steps:',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  '          artifact-ids: ${{ matrix.id }}',
  '          path: attest-assets',
  '      - uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2',
  '        with:',
  '          subject-path: attest-assets/*.nimiapp',
  '  aggregate:',
  '    needs: artifacts',
  "    if: ${{ !cancelled() && needs.artifacts.result == 'success' }}",
  '    outputs:',
  '      artifact_id: ${{ steps.upload.outputs.artifact-id }}',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  '        with:',
  "          node-version: '>=24.24.0 <25.0.0'",
  '          check-latest: true',
  '          package-manager-cache: false',
  '      - run: corepack enable',
  '      - run: pnpm install --frozen-lockfile',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  '          artifact-ids: ${{ needs.artifacts.outputs.ids }}',
  '          path: ${{ runner.temp }}/target-assets',
  '      - name: Collect one complete artifact per declared desktop target',
  '        id: collect',
  '        env:',
  '          MATRIX: ${{ needs.artifacts.outputs.matrix }}',
  '        shell: node {0}',
  '        run: |',
  '          const { constants, copyFileSync, mkdirSync, readdirSync, readFileSync } = require("node:fs");',
  '          const out = "dist/nimi-app";',
  '          mkdirSync(out, { recursive: true });',
  '          if (readdirSync(out).length) throw Error("Expected an empty aggregate directory");',
  '          const { include } = JSON.parse(process.env.MATRIX);',
  '          const input = `${process.env.RUNNER_TEMP}/target-assets`;',
  '          if (include.length > 1 && readdirSync(input).length !== include.length) throw Error("Unexpected desktop artifact count");',
  '          for (const { target } of include) {',
  '            // download-artifact v8 extracts one match directly into the requested path.',
  '            const dir = include.length === 1 ? input : `${input}/nimi-app-${target}`;',
  '            const files = readdirSync(dir);',
  '            const meta = files.find(file => file.endsWith(`-${target}.target.json`));',
  '            const stem = meta?.slice(0, -".target.json".length);',
  '            if (!meta || files.length !== 3 || !files.includes(`${stem}.nimiapp`) || !files.includes(`${stem}.app-info.json`)',
  '                || JSON.parse(readFileSync(`${dir}/${meta}`)).target_id !== target) throw Error(`Invalid artifact for ${target}`);',
  '            for (const file of files) copyFileSync(`${dir}/${file}`, `${out}/${file}`, constants.COPYFILE_EXCL);',
  '          }',
  '      - run: pnpm exec nimi-app pack --aggregate',
  '      - id: upload',
  '        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1',
  '        with:',
  '          name: nimi-app-release-candidate',
  '          path: |',
  '            dist/nimi-app/*.nimiapp',
  '            dist/nimi-app/*.target.json',
  '            dist/nimi-app/*.app-info.json',
  '            dist/nimi-app/*.candidate.json',
  '          if-no-files-found: error',
  '  release:',
  "    if: ${{ !cancelled() && needs.aggregate.result == 'success' && needs.attest-target.result == 'success' && github.event_name == 'push' && github.ref_type == 'tag' }}",
  '    needs: [aggregate, attest-target]',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: write',
  '    steps:',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  "          artifact-ids: ${{ needs.aggregate.outputs.artifact_id || 'invalid' }}",
  '          path: release-assets',
  '      - name: Publish the immutable GitHub Release set',
  '        env:',
  '          GH_TOKEN: ${{ github.token }}',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          shopt -s nullglob',
  '          verify_release() {',
  '            local verification_log',
  '            verification_log=$(mktemp)',
  '            for attempt in 1 2 3 4 5 6; do',
  '              if gh release verify "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" >"$verification_log" 2>&1; then',
  '                cat "$verification_log"',
  '                rm "$verification_log"',
  '                return 0',
  '              fi',
  '              cat "$verification_log"',
  '              if ! grep -q "no attestations for tag" "$verification_log" || test "$attempt" = 6; then',
  '                rm "$verification_log"',
  '                echo "::error title=Release verification failed::Inspect the error above. A published immutable Release must not be replaced; re-run failed jobs after its proof is available."',
  '                return 1',
  '              fi',
  '              echo "Waiting for GitHub to make the new immutable Release attestation available (attempt $attempt/6)."',
  '              sleep 10',
  '            done',
  '          }',
  '          assets=(release-assets/*.nimiapp release-assets/*.app-info.json release-assets/*.candidate.json)',
  '          test "${#assets[@]}" -gt 0',
  "          expected=$(printf '%s\\n' \"${assets[@]##*/}\" | jq -R -s -c 'split(\"\\n\")[:-1] | sort')",
  '          if release_id=$(gh release view "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --json databaseId --jq .databaseId 2>/dev/null); then',
  '            release_json=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id")',
  '            existing=$(jq -c \'.assets | map(.name) | sort\' <<<"$release_json")',
  "            unexpected=$(jq -n --argjson existing \"$existing\" --argjson expected \"$expected\" '$existing - $expected | length')",
  '            test "$unexpected" -eq 0',
  '            if test "$(jq -r .draft <<<"$release_json")" = false; then',
  '              test "$existing" = "$expected"',
  '              verify_release',
  '              for asset in "${assets[@]}"; do gh release verify-asset "$GITHUB_REF_NAME" "$asset" --repo "$GITHUB_REPOSITORY"; done',
  '              exit 0',
  '            fi',
  '          else',
  '            tag_object=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$GITHUB_REF_NAME" --jq .object.sha)',
  '            gh api "repos/$GITHUB_REPOSITORY/git/tags/$tag_object" --jq .message > release-notes.md',
  '            gh release create "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --draft --verify-tag --title "$GITHUB_REF_NAME" --notes-file release-notes.md',
  '            release_id=$(gh release view "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --json databaseId --jq .databaseId)',
  '            release_json=$(gh api "repos/$GITHUB_REPOSITORY/releases/$release_id")',
  '          fi',
  '          verify_dir=$(mktemp -d)',
  '          for asset in "${assets[@]}"; do',
  '            name=$(basename "$asset")',
  '            if jq -e --arg name "$name" \'.assets[] | select(.name == $name)\' <<<"$release_json" >/dev/null; then',
  '              gh release download "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --pattern "$name" --dir "$verify_dir"',
  '              cmp "$asset" "$verify_dir/$name"',
  '            else',
  '              gh release upload "$GITHUB_REF_NAME" "$asset" --repo "$GITHUB_REPOSITORY"',
  '            fi',
  '          done',
  '          gh release edit "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --draft=false',
  '          verify_release',
  '          for asset in "${assets[@]}"; do gh release verify-asset "$GITHUB_REF_NAME" "$asset" --repo "$GITHUB_REPOSITORY"; done',
  '',
].join('\n');

export function managedAppReleaseWorkflowSource(targetDir) {
  return releaseWorkflow(readBuildConfig(targetDir));
}

function jsonFile(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function normalizeExplicitAppId(input) {
  const raw = String(input || '');
  if (raw !== raw.trim() || raw !== raw.toLowerCase() || !isAppId(raw)) {
    throw new Error(`Invalid app id: ${input}`);
  }
  return raw;
}

function normalizeAppVersion(input) {
  const value = String(input || DEFAULT_APP_VERSION);
  if (value !== value.trim() || !SEMVER_PATTERN.test(value)) {
    throw new Error(`Invalid initial App version: ${input}`);
  }
  return value;
}

function resolveAppId(options) {
  if (String(options.appId || '').trim()) {
    return normalizeExplicitAppId(options.appId);
  }
  return DEFAULT_APP_ID;
}

function packageSafeName(input) {
  const normalized = String(input || DEFAULT_APP_ID)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || DEFAULT_APP_ID;
}

function validateNpmPackageSegment(segment) {
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/u.test(segment);
}

function normalizeExplicitPackageName(input) {
  const raw = String(input || '');
  const normalized = raw.trim();
  if (raw !== normalized || !normalized || normalized.length > 214 || /\s/.test(normalized)) {
    throw new Error(`Invalid npm package name: ${input}`);
  }
  if (normalized.startsWith('@')) {
    const scopedMatch = normalized.match(/^@([^/]+)\/(.+)$/);
    if (!scopedMatch || !validateNpmPackageSegment(scopedMatch[1]) || !validateNpmPackageSegment(scopedMatch[2])) {
      throw new Error(`Invalid npm package name: ${input}`);
    }
    return normalized;
  }
  if (!validateNpmPackageSegment(normalized)) {
    throw new Error(`Invalid npm package name: ${input}`);
  }
  return normalized;
}

function resolvePackageName(options, appId) {
  if (String(options.packageName || '').trim()) {
    return normalizeExplicitPackageName(options.packageName);
  }
  return packageSafeName(appId);
}

function cargoSafeNameFromPackageName(input) {
  const normalized = String(input || DEFAULT_APP_ID)
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/\//g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || DEFAULT_APP_ID;
}

function appSlugFromAppId(appId) {
  return packageSafeName(appId);
}

function nativeBundleIdentifierFromAppId(appId) {
  const suffix = String(appId || DEFAULT_APP_ID)
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');
  return `ai.nimi.apps.${suffix || DEFAULT_APP_ID}`;
}

function normalizeDisplayName(input) {
  const value = String(input ?? '');
  if (!value.trim() || value.length > 120 || /[\0\r\n]/.test(value)) {
    throw new Error('Display Name must be non-empty, at most 120 characters, and one line');
  }
  return value.trim();
}

function normalizeAuthor(input) {
  const value = String(input ?? '');
  if (!value) return '';
  if (!value.trim() || value.length > 214 || /[\0\r\n]/.test(value)) {
    throw new Error('Author must be at most 214 characters and one line');
  }
  return value;
}

function assertNonLabIdentity(identity) {
  const normalizedTitle = identity.appTitle.trim().toLowerCase();
  const reserved = [
    identity.appId === 'nimi.lab',
    normalizedTitle === 'nimi lab',
    identity.packageName === '@nimiplatform/lab',
    identity.nativeBundleIdentifier === 'ai.nimi.apps.nimi.lab',
    identity.cargoPackageName === 'nimiapp-lab-shell',
    identity.appSlug === 'nimi-lab',
  ];
  if (reserved.some(Boolean)) {
    throw new Error('Nimi Lab canonical identity is reserved and cannot be scaffolded');
  }
}

function deriveScaffoldDevPort(appId) {
  let hash = 0;
  for (const char of String(appId || DEFAULT_APP_ID)) {
    hash = (hash * 31 + char.charCodeAt(0)) % 100;
  }
  return 1430 + hash;
}

function resolveCarriersInput(carrierInput, platformInput) {
  if (platformInput !== undefined && String(platformInput).trim() !== '') {
    throw new Error('--platform is retired on create; use --carrier (managed-web, native, web, or comma-separated carriers)');
  }
  if (Array.isArray(carrierInput)) {
    if (carrierInput.length === 0) return Object.freeze(['managed-web']);
    const seen = new Set();
    const out = [];
    for (const item of carrierInput) {
      const value = String(item || '').trim();
      if (!SUPPORTED_CARRIERS.includes(value)) {
        throw new Error(`Unsupported App carrier: ${value} (expected subset of ${SUPPORTED_CARRIERS.join(', ')})`);
      }
      if (seen.has(value)) throw new Error(`Duplicate App carrier: ${value}`);
      seen.add(value);
      out.push(value);
    }
    return Object.freeze(out);
  }
  const normalized = String(carrierInput || '').trim();
  if (!normalized) return Object.freeze(['managed-web']);
  const parts = normalized.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return Object.freeze(['managed-web']);
  return resolveCarriersInput(parts);
}

function resolveProfile(options) {
  const profile = String(options.profile || '').trim() || 'standalone';
  if (!SUPPORTED_APP_SCAFFOLD_PROFILES.includes(profile)) {
    throw new Error(`Unsupported app scaffold profile: ${profile}`);
  }
  return profile;
}

function buildAppIdentity({
  profile = 'standalone',
  carriers = ['managed-web'],
  appId,
  appTitle,
  version = DEFAULT_APP_VERSION,
  packageName,
  author = '',
  devPort = undefined,
}) {
  const normalizedCarriers = resolveCarriersInput(carriers);
  const resolvedPackageName = packageName || packageSafeName(appId);
  const hasManagedWeb = normalizedCarriers.includes('managed-web');
  const hasNative = normalizedCarriers.includes('native');
  const hasWeb = normalizedCarriers.includes('web');
  const hasMobile = normalizedCarriers.includes('mobile');
  const identity = {
    appId,
    appTitle,
    carriers: normalizedCarriers,
    hasManagedWeb,
    hasNative,
    hasWeb,
    hasMobile,
    hasDesktopCarrier: hasManagedWeb || hasNative,
    isManagedWebOnly: hasManagedWeb && !hasNative,
    isHybridNative: hasNative && (hasWeb || hasManagedWeb),
    version: normalizeAppVersion(version),
    profile,
    packageName: resolvedPackageName,
    cargoPackageName: `${cargoSafeNameFromPackageName(resolvedPackageName)}-shell`,
    nativeBundleIdentifier: nativeBundleIdentifierFromAppId(appId),
    appSlug: appSlugFromAppId(appId),
    appAccessItems: normalizeAppAccessItems(['runtime.consume']),
    devPort: devPort ?? deriveScaffoldDevPort(appId),
    author: normalizeAuthor(author),
  };
  assertNonLabIdentity(identity);
  return identity;
}

export function resolveAppScaffoldCreateInput({ cwd, options = {} }) {
  if (options.features !== undefined && String(options.features).trim() !== '') {
    throw new Error('--features is retired in nimi.app.yaml v2; declare ai_slots in nimi.app.yaml instead');
  }
  const profile = resolveProfile(options);
  const carriers = resolveCarriersInput(options.carrier, options.platform);
  if (carriers.includes('mobile')) {
    throw new Error('The starter supports managed-web, native and web. For Android, integrate @nimiplatform/app-shell/mobile into a Capacitor project and declare local_development.mobile.command.');
  }
  const appId = resolveAppId(options);
  const appTitle = normalizeDisplayName(options.title || options.name || DEFAULT_APP_TITLE);
  const version = normalizeAppVersion(options.version);
  const packageName = resolvePackageName(options, appId);
  const author = normalizeAuthor(options.author || '');
  const targetDir = path.resolve(cwd, String(options.dir || '').trim() || appId);
  const identity = buildAppIdentity({
    profile,
    carriers,
    appId,
    appTitle,
    version,
    packageName,
    author,
  });
  return Object.freeze({
    carriers: identity.carriers,
    profile,
    appId,
    appTitle,
    version,
    packageName,
    author,
    targetDir,
  });
}

function buildRuntimeDependencies(versions, identity) {
  const dependencies = {
    '@nimiplatform/sdk': versions.sdkVersion,
    '@nimiplatform/app-shell': versions.appShellVersion,
    ...(identity.hasNative ? { '@nimiplatform/kit': versions.kitVersion } : {}),
  };
  for (const [name, version] of Object.entries(dependencies)) {
    validateAppScaffoldNpmRegistryVersion(version, name);
  }
  return dependencies;
}

function buildDevDependencies(versions, identity) {
  const devDependencies = {
    '@nimiplatform/app-tools': versions.appToolsVersion,
    '@nimiplatform/nimi-coding': versions.nimicodingVersion,
    '@types/node': versions.nodeTypesVersion,
    typescript: versions.typescriptVersion,
    vite: versions.viteVersion,
    ...(identity.hasNative ? {
      '@electron/packager': versions.electronPackagerVersion,
      electron: versions.electronVersion,
      esbuild: versions.esbuildVersion,
      pngjs: versions.pngjsVersion,
      yaml: versions.yamlVersion,
    } : {}),
  };
  for (const [name, version] of Object.entries(devDependencies)) {
    validateAppScaffoldNpmRegistryVersion(version, name);
  }
  return devDependencies;
}

function buildPackageJson(versions, identity) {
  const dependencies = buildRuntimeDependencies(versions, identity);
  const devDependencies = buildDevDependencies(versions, identity);

  const scripts = identity.hasDesktopCarrier
    ? {
        dev: 'nimi-app dev --shell electron',
        'dev:renderer': identity.isHybridNative
          ? `vite --mode desktop --host 127.0.0.1 --port ${identity.devPort} --strictPort`
          : `vite --host 127.0.0.1 --port ${identity.devPort} --strictPort`,
        'dev:shell': 'nimi-app dev',
        ...(identity.hasNative ? { 'dev:electron': 'nimi-app dev --shell electron' } : {}),
        ...(identity.hasWeb ? { 'dev:web-renderer': 'vite' } : {}),
        init: 'nimi-app init',
        sync: 'nimi-app sync',
        check: 'nimi-app check',
        test: 'nimi-app test',
        'test:app': 'tsc --noEmit',
        'app:build': 'nimi-app build',
        pack: 'nimi-app pack',
        typecheck: 'tsc --noEmit',
        build: 'tsc --noEmit && vite build',
        ...(identity.hasWeb ? {
          'build:release': 'tsc --noEmit && vite build --mode web-release',
          ...(identity.hasNative ? {
            'build:web': 'tsc --noEmit && vite build',
            'build:web:release': 'tsc --noEmit && vite build --mode web-release',
          } : {}),
        } : {}),
        ...(identity.hasNative ? {
          ...(identity.isHybridNative ? { 'build:desktop': 'tsc --noEmit && vite build --mode desktop-release' } : {}),
          'build:electron': 'tsc -p tsconfig.electron.json && node scripts/bundle-electron-preload.mjs',
          'build:electron:production': identity.isHybridNative
            ? 'node scripts/clean-electron-production.mjs && pnpm run build:desktop && pnpm run build:electron && node scripts/package-electron-production.mjs'
            : 'node scripts/clean-electron-production.mjs && pnpm run build && pnpm run build:electron && node scripts/package-electron-production.mjs',
          postinstall: 'install-electron --no',
        } : {}),
      }
    : {
        dev: 'nimi-app dev --platform web',
        'dev:web-renderer': 'vite',
        init: 'nimi-app init',
        sync: 'nimi-app sync',
        check: 'nimi-app check',
        test: 'nimi-app test',
        'test:app': 'tsc --noEmit',
        'app:build': 'nimi-app build',
        typecheck: 'tsc --noEmit',
        build: 'tsc --noEmit && vite build',
        'build:release': 'tsc --noEmit && vite build --mode web-release',
      };

  const packageJson = {
    name: identity.packageName,
    version: identity.version,
    private: true,
    license: 'MIT',
    type: 'module',
    ...(identity.hasNative ? { main: 'dist-electron/main.js' } : {}),
    packageManager: versions.packageManager,
    engines: { node: appToolsPackage.engines.node },
    pnpm: {
      onlyBuiltDependencies: identity.hasNative ? ['electron', 'esbuild', 'protobufjs'] : ['esbuild'],
    },
    scripts,
    dependencies,
    devDependencies,
  };
  if (identity.author) {
    packageJson.author = identity.author;
  }
  return packageJson;
}

export function buildNimiAppManifest(identity) {
  const localDev = {};
  if (identity.hasDesktopCarrier) {
    localDev.electron = { renderer_origin: `http://127.0.0.1:${identity.devPort}` };
  }
  if (identity.hasWeb) {
    localDev.web = webDevelopmentInput();
  }
  const defaultBuildCommand = identity.hasNative && !identity.hasManagedWeb && !identity.hasWeb
    ? 'pnpm run build:electron:production'
    : 'pnpm run build';
  const buildSection = identity.isHybridNative
    ? {
        output_dir: DEFAULT_BUILD_OUTPUT_DIR,
        test_command: 'pnpm run test:app',
        targets: {
          ...(identity.hasManagedWeb ? {
            'desktop-universal': {
              payload_path: DEFAULT_BUILD_OUTPUT_DIR,
              runtime_entry: 'payload/index.html',
              build_command: 'pnpm run build',
            },
          } : {}),
          'windows-x86_64': {
            payload_path: `dist-electron-package/${identity.cargoPackageName}-win32-x64`,
            runtime_entry: `payload/${identity.cargoPackageName}.exe`,
            build_command: 'pnpm run build:electron:production',
          },
          'macos-aarch64': {
            payload_path: `dist-electron-package/${identity.cargoPackageName}-darwin-arm64`,
            runtime_entry: `payload/${identity.cargoPackageName}.app/Contents/MacOS/${identity.cargoPackageName}`,
            build_command: 'pnpm run build:electron:production',
          },
          ...(identity.hasWeb ? {
            web: {
              payload_path: 'dist-web',
              runtime_entry: 'payload/index.html',
              build_command: 'pnpm run build:web',
            },
          } : {}),
        },
      }
    : {
        output_dir: DEFAULT_BUILD_OUTPUT_DIR,
        build_command: defaultBuildCommand,
        test_command: 'pnpm run test:app',
      };
  return YAML.stringify({
    schema_version: MANIFEST_SCHEMA_VERSION,
    app_id: identity.appId,
    profile: identity.profile,
    manifest_role: 'submitted-input',
    carriers: [...identity.carriers],
    locales: {
      en: {
        display_name: identity.appTitle,
        summary: '',
      },
    },
    surface_tone: 'auto',
    app_access: identity.appAccessItems,
    ai_slots: [
      {
        slot_id: 'main',
        capability_contract: 'text.generate',
        label: 'Main Model',
        required: true,
      },
    ],
    storage_policy: { kind: 'nimi-mediated-default' },
    build: buildSection,
    ...(identity.isManagedWebOnly ? {
      desktop: {
        window: {
          title_bar_style: 'hidden',
        },
      },
    } : {}),
    metadata: {
      icon: 'assets/app-icon.png',
    },
    ...(Object.keys(localDev).length > 0 ? { local_development: localDev } : {}),
  }, { lineWidth: 0 });
}

function escapeHtmlText(input) {
  return String(input)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function applyIdentityReplacement(content, manifest, target) {
  const replacements = new Map();
  for (const field of manifest.identityReplacementOrder) {
    const from = manifest.sourceIdentity[field];
    const to = target[field];
    if (from === undefined || to === undefined) {
      throw new Error(`Identity replacement field missing: ${field}`);
    }
    if (replacements.has(from)) continue;
    replacements.set(from, to);
  }
  const pattern = [...replacements.keys()]
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('|');
  if (!pattern) return content;
  return content.replace(new RegExp(pattern, 'gu'), (value) => replacements.get(value));
}

function targetIdentityMap(identity) {
  return {
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    packageName: identity.packageName,
    cargoPackageName: identity.cargoPackageName,
    appId: identity.appId,
    appTitle: identity.appTitle,
    appSlug: identity.appSlug,
    devPort: String(identity.devPort),
  };
}

function renderDefaultStarterTemplateFiles(identity) {
  const { baseDir, manifest } = loadDefaultStarterSource();
  const target = targetIdentityMap(identity);
  const files = manifest.files.map((entry) => {
    const raw = readDefaultStarterSourceFile(baseDir, entry.path);
    let content = entry.path === 'index.html'
      ? raw.split(manifest.sourceIdentity.appTitle).join(escapeHtmlText(identity.appTitle))
      : applyIdentityReplacement(raw, manifest, target);
    if (entry.path === 'src/main.ts' && identity.hasNative && !identity.isHybridNative) {
      content = `import '@nimiplatform/app-shell/runtime';\n${content}`;
    }
    return {
      path: entry.path,
      content,
      mutationClass: entry.class,
      ownerKind: 'carrier',
      ownerId: 'default-starter',
    };
  });
  if (identity.isHybridNative) {
    files.push({
      path: 'src/main.desktop.ts',
      content: [
        "import '@nimiplatform/app-shell/runtime';",
        "import './main';",
        '',
      ].join('\n'),
      mutationClass: 'app-owned product code',
      ownerKind: 'carrier',
      ownerId: 'default-starter',
    });
  }
  return files;
}

export function renderInitialAppLicense(templateLicense, holder) {
  const copyrightLines = [...templateLicense.matchAll(TEMPLATE_LICENSE_COPYRIGHT_LINE)];
  if (copyrightLines.length !== 1) {
    throw new Error('Template LICENSE must contain exactly one copyright line');
  }
  return templateLicense.replace(TEMPLATE_LICENSE_COPYRIGHT_LINE, (_line, year) => `Copyright (c) ${year} ${holder}`);
}

export function renderTemplateLicenseNotice(templateLicense) {
  return `${TEMPLATE_LICENSE_NOTICE_HEADER}${templateLicense}`;
}

function readTemplateLicense() {
  const { baseDir } = loadDefaultStarterSource();
  return readDefaultStarterSourceFile(baseDir, 'LICENSE');
}

function withFileOwner(files, ownerKind, ownerId) {
  return files.map((file) => ({
    ...file,
    ownerKind: file.ownerKind ?? ownerKind,
    ownerId: file.ownerId ?? ownerId,
  }));
}

export function validateScaffoldFileOwnership(files) {
  const filesByPath = new Map();
  const filesByCollisionKey = new Map();
  for (const file of files) {
    const relativePath = String(file?.path || '');
    if (
      !relativePath
      || relativePath.startsWith('/')
      || relativePath.endsWith('/')
      || relativePath.includes('\\')
      || relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')
      || path.posix.normalize(relativePath) !== relativePath
    ) {
      throw new Error(`Scaffold file path is invalid: ${relativePath || 'missing'}`);
    }
    if (!file.ownerKind || !file.ownerId) {
      throw new Error(`Scaffold file ownership is missing: ${relativePath}`);
    }
    const collisionKey = relativePath.toLowerCase();
    const existing = filesByCollisionKey.get(collisionKey);
    if (existing) {
      throw new Error(
        `Scaffold file ownership collision: ${existing.path} and ${relativePath}: ${existing.ownerKind}/${existing.ownerId} and ${file.ownerKind}/${file.ownerId}`,
      );
    }
    filesByCollisionKey.set(collisionKey, file);
    filesByPath.set(relativePath, file);
  }
  for (const [relativePath, file] of filesByPath) {
    const segments = relativePath.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      const prefix = segments.slice(0, index).join('/');
      const prefixFile = filesByCollisionKey.get(prefix.toLowerCase());
      if (prefixFile) {
        throw new Error(
          `Scaffold file/directory prefix collision: ${prefix}: ${prefixFile.ownerKind}/${prefixFile.ownerId} and ${file.ownerKind}/${file.ownerId}`,
        );
      }
    }
  }
  return filesByPath;
}

function normalizePathList(paths) {
  return [...paths].sort((left, right) => left.localeCompare(right));
}

export function hashScaffoldContent(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function hashScaffoldManagedContent(relativePath, content) {
  if (relativePath !== 'nimi.app.yaml') return hashScaffoldContent(content);
  const manifest = YAML.parse(content.toString());
  for (const field of APP_AUTHOR_DECLARATION_FIELDS) delete manifest[field];
  if (manifest.local_development) {
    delete manifest.local_development.web;
    delete manifest.local_development.mobile;
    if (Object.keys(manifest.local_development).length === 0) delete manifest.local_development;
  }
  return hashScaffoldContent(YAML.stringify(manifest, { lineWidth: 0 }));
}

function buildIdentityMapping(identity) {
  return {
    appId: identity.appId,
    displayName: identity.appTitle,
    version: identity.version,
    carriers: [...identity.carriers],
    npmPackageName: identity.packageName,
    author: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    appSlug: identity.appSlug,
    devPort: identity.devPort,
    devRendererOrigin: identity.hasDesktopCarrier ? `http://127.0.0.1:${identity.devPort}` : null,
    targetDir: null,
  };
}

function buildScaffoldLock(identity, files) {
  const taxonomy = {
    'package-owned projection': [],
    'scaffold-managed glue': [],
    'app-owned product code': [],
  };
  const managedFileHashes = {};
  const appOwnedInitialHashes = {};

  for (const file of files) {
    const mutationClass = file.mutationClass;
    taxonomy[mutationClass].push(file.path);
    if (mutationClass === 'app-owned product code') {
      appOwnedInitialHashes[file.path] = { class: mutationClass };
      continue;
    }
    managedFileHashes[file.path] = {
      class: mutationClass,
      sha256: hashScaffoldManagedContent(file.path, file.content),
    };
  }

  return {
    lockVersion: SCAFFOLD_LOCK_VERSION,
    scaffoldVersion: SCAFFOLD_VERSION,
    profile: identity.profile,
    carriers: [...identity.carriers],
    appId: identity.appId,
    appTitle: identity.appTitle,
    version: identity.version,
    packageName: identity.packageName,
    packageAuthor: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    appIdentity: buildIdentityMapping(identity),
    managedFileTaxonomy: {
      packageOwnedProjection: normalizePathList(taxonomy['package-owned projection']),
      scaffoldManagedGlue: normalizePathList(taxonomy['scaffold-managed glue']),
      appOwnedProductCode: normalizePathList(taxonomy['app-owned product code']),
    },
    managedFileHashes,
    appOwnedInitialHashes,
    semantics: {
      initRole: 'developer-scaffold-initialization-after-install',
      nimicodingProjectionOwner: '@nimiplatform/nimi-coding',
      nimicodingApplyCommand: 'pnpm exec nimicoding sync --apply --json',
      nimicodingCheckCommand: 'pnpm exec nimicoding sync --check --json',
      syncAndCheckRole: 'developer-scaffold-maintenance-only',
      lockfilePolicy: LOCKFILE_POLICY,
      ignoredVerificationArtifacts: ['dist/'],
    },
  };
}

export function buildAppScaffoldSnapshot({
  targetDir,
  profile = 'standalone',
  carriers = ['managed-web'],
  versions,
  appId,
  appTitle,
  version = DEFAULT_APP_VERSION,
  packageName,
  author = '',
  devPort = undefined,
}) {
  const identity = buildAppIdentity({
    profile,
    carriers,
    appId,
    appTitle,
    version,
    packageName,
    author,
    devPort,
  });
  const templateLicense = readTemplateLicense();
  // Create files: strictly <10 files for managed-web / web starters.
  const createFiles = [
    ...withFileOwner([
      {
        path: '.gitignore',
        content: GENERATED_GITIGNORE,
        mutationClass: 'app-owned product code',
      },
      {
        path: 'LICENSE',
        content: renderInitialAppLicense(templateLicense, identity.author || identity.appTitle),
        mutationClass: 'app-owned product code',
      },
      {
        path: 'package.json',
        content: jsonFile(buildPackageJson(versions, identity)),
        mutationClass: 'app-owned product code',
      },
      {
        path: 'nimi.app.yaml',
        content: buildNimiAppManifest(identity),
        mutationClass: 'scaffold-managed glue',
      },
    ], 'carrier', 'structured'),
    ...renderDefaultStarterTemplateFiles(identity),
    ...withFileOwner(buildDefaultStarterFiles(identity), 'generated-glue', 'carrier-config'),
  ];
  validateScaffoldFileOwnership(createFiles);

  const guidanceFiles = lifecycleSkillFiles();
  const initOnlyManagedFiles = [
    {
      path: SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH,
      content: renderTemplateLicenseNotice(templateLicense),
      mutationClass: 'scaffold-managed glue',
      ownerKind: 'carrier',
      ownerId: 'license-notice',
    },
    ...(identity.hasDesktopCarrier ? [{
      path: '.github/workflows/nimi-app-release.yml',
      content: managedAppReleaseWorkflowSource(targetDir),
      mutationClass: 'scaffold-managed glue',
      ownerKind: 'carrier',
      ownerId: 'release-workflow',
    }] : []),
    ...guidanceFiles,
  ];
  const filesWithoutLock = [...createFiles, ...initOnlyManagedFiles];
  const lock = buildScaffoldLock(identity, filesWithoutLock);
  const initFiles = [
    ...initOnlyManagedFiles,
    {
      path: SCAFFOLD_LOCK_PATH,
      content: jsonFile(lock),
      mutationClass: 'scaffold-managed glue',
      ownerKind: 'scaffold-state',
      ownerId: 'lock',
    },
  ];
  const allFiles = [...createFiles, ...initFiles];
  const filesByPath = validateScaffoldFileOwnership(allFiles);

  return {
    appId: identity.appId,
    appTitle: identity.appTitle,
    version: identity.version,
    profile: identity.profile,
    carriers: identity.carriers,
    packageName: identity.packageName,
    packageAuthor: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    files: allFiles,
    createFiles,
    initFiles,
    filesWithoutLock,
    lock,
    filesByPath,
  };
}

export function buildAppScaffoldSnapshotFromProject({ targetDir, manifest, packageJson, versions, appTitleOverride = undefined }) {
  const parsed = typeof manifest === 'string' || manifest?.hasDesktopCarrier === undefined
    ? parseAppManifestV2(manifest)
    : manifest;
  let devPort;
  const rendererOrigin = parsed.local_development?.electron?.renderer_origin;
  if (typeof rendererOrigin === 'string' && rendererOrigin) {
    try {
      const parsedPort = Number(new URL(rendererOrigin).port);
      if (Number.isInteger(parsedPort) && parsedPort > 0) devPort = parsedPort;
    } catch {
      // Validated by manifest/carrier check
    }
  }
  const rawAuthor = packageJson?.author;
  const author = typeof rawAuthor === 'object' && rawAuthor !== null
    ? String(rawAuthor.name || '')
    : typeof rawAuthor === 'string'
      ? rawAuthor
      : '';
  return buildAppScaffoldSnapshot({
    targetDir,
    profile: parsed.profile,
    carriers: [...parsed.carriers],
    versions,
    appId: parsed.app_id,
    appTitle: appTitleOverride ?? parsed.display_name,
    version: packageJson?.version,
    packageName: packageJson?.name,
    author,
    devPort,
  });
}

export function buildAppScaffoldCreatePlan({ cwd, options = {}, versions, topology = null }) {
  const resolvedInput = resolveAppScaffoldCreateInput({ cwd, options });
  const snapshot = buildAppScaffoldSnapshot({
    profile: resolvedInput.profile,
    carriers: [...resolvedInput.carriers],
    versions,
    appId: resolvedInput.appId,
    appTitle: resolvedInput.appTitle,
    version: resolvedInput.version,
    packageName: resolvedInput.packageName,
    author: resolvedInput.author,
  });
  const { dependencies, devDependencies } = JSON.parse(snapshot.filesByPath.get('package.json').content);
  return Object.freeze({
    resolvedInput,
    snapshot,
    preview: Object.freeze({
      targetDir: resolvedInput.targetDir,
      profile: resolvedInput.profile,
      carriers: [...resolvedInput.carriers],
      identity: snapshot.lock.appIdentity,
      createFileCount: snapshot.createFiles.length,
      npmDependencies: { ...dependencies, ...devDependencies },
      topology,
    }),
  });
}

export function createAppScaffold(input) {
  const { cwd, options, versions, createFileTree, ensureDirEmptyOrMissing } = input;
  const plan = input.plan || buildAppScaffoldCreatePlan({ cwd, options, versions });
  const { targetDir, profile, carriers } = plan.resolvedInput;
  const { snapshot } = plan;
  ensureDirEmptyOrMissing(targetDir);
  try {
    input.mkdirSync(targetDir, { recursive: true });
    createFileTree(targetDir, snapshot.createFiles);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown filesystem failure');
    throw new Error(`Scaffold materialization failed; inspect the exact residual target ${targetDir}: ${message}`);
  }
  const payload = {
    ok: true,
    command: 'create',
    dir: targetDir,
    profile,
    carriers: [...carriers],
    createFileCount: snapshot.createFiles.length,
    preview: plan.preview,
  };
  if (!options.silent) {
    process.stdout.write(`[nimi-app] created ${profile} app scaffold (${carriers.join(', ')}) at ${targetDir}\n`);
    const next = carriers.length === 1 && carriers[0] === 'web'
      ? 'pnpm install && pnpm run init (then run pnpm run dev for local WebRTC development)'
      : 'pnpm install && pnpm run init';
    process.stdout.write(`[nimi-app] next: ${next}\n`);
  }
  return payload;
}
