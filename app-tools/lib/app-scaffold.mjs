import { isAppId } from './app-identifiers.mjs';
import { WEB_BASE_TEMPLATE_PATHS, webDevelopmentInput, webBuildProfile, webPackage, webDependencyMatrix } from './web-scaffold.mjs';
import { resolveDesktopAppScaffoldFeatures, resolveWebAppScaffoldFeatures } from './app-scaffold-capabilities.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { gte, minVersion } from 'semver';
import { lifecycleSkillFiles } from './app-lifecycle-guidance.mjs';
import {
  WORKBENCH_CORE_SOURCE_ROOT,
  readAppSourceFile,
  resolveAppSource,
} from '../scripts/sync-app-source.mjs';
import { loadDefaultStarterSource, readDefaultStarterSourceFile } from './app-scaffold-default-source.mjs';
import { normalizeAppAccessItems } from './app-access-declaration.mjs';
import {
  resolveAppScaffoldCandidateFeatures,
  resolveAppScaffoldFeatures,
  resolveAppScaffoldIntentFeatures,
  validateAppScaffoldNpmRegistryVersion,
} from './app-scaffold-capabilities.mjs';
import {
  SUPPORTED_APP_SCAFFOLD_PROFILES,
  buildDefaultStarterFiles,
} from './app-scaffold-profiles.mjs';

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-009b
export { SUPPORTED_APP_SCAFFOLD_PROFILES };
const DEFAULT_APP_ID = 'my.nimi-app';
const DEFAULT_APP_TITLE = 'My Nimi App';
const DEFAULT_APP_VERSION = '0.1.0';
const SEMVER_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
export const SCAFFOLD_INTENT_VERSION = 4;
export const SCAFFOLD_LOCK_VERSION = 4;
export const SCAFFOLD_VERSION = '2026-10-13.standard-app-navigation-v1';
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-021
export function assertStandardNavigationKit(spec) {
  const minimum = typeof spec === 'string' ? minVersion(spec) : null;
  if (!minimum || !gte(minimum, '0.21.0')) {
    throw new Error('Standard App navigation requires Kit >=0.21.0. Complete the manual navigation, managed Host, Kit and scaffold contract migration together before sync; no files were written.');
  }
}
export const SCAFFOLD_STATE_DIR = '.nimi/app-scaffold';
export const SCAFFOLD_INTENT_PATH = `${SCAFFOLD_STATE_DIR}/intent.json`;
export const SCAFFOLD_LOCK_PATH = `${SCAFFOLD_STATE_DIR}/lock.json`;
// The template's own license notice, kept for the template-derived portions of
// a generated project. The project root LICENSE is the App's own file.
export const SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH = 'licenses/nimi-app-template.txt';
// Files that earlier scaffold versions managed and that now belong to the App.
// Sync records the new owner and leaves the existing file exactly as it is.
export const SCAFFOLD_APP_OWNED_HANDOVER_PATHS = Object.freeze(['LICENSE', 'README.md', 'SECURITY.md']);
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
const LOCKFILE_POLICY = 'author-install-generates-lockfile';
const GENERATED_GITIGNORE = [
  'node_modules/',
  'dist/',
  'dist-web/',
  'dist-mobile/',
  'dist-electron/',
  'dist-electron-package/',
  'src-tauri/target/',
  '.env.local',
  '.env.*.local',
  '.nimi/local/',
  '.turbo/',
  '.vite/',
  '.DS_Store',
  '',
].join('\n');

const APP_RELEASE_WORKFLOW = [
  'name: nimi-app-release',
  'on:',
  '  pull_request:',
  '  push:',
  '    tags:',
  "      - 'v*'",
  '  workflow_dispatch: {}',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  prepare:',
  '    runs-on: ubuntu-latest',
  '    outputs:',
  '      matrix: ${{ steps.matrix.outputs.matrix }}',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          fetch-depth: 0',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0',
  '        with:',
  '          node-version: 24',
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
  '      - name: Require protected tags and immutable releases',
  "        if: github.event_name == 'push' && github.ref_type == 'tag'",
  '        env:',
  '          GH_TOKEN: ${{ secrets.NIMI_REPOSITORY_ADMIN_TOKEN }}',
  '        shell: bash',
  '        run: |',
  "          if test -z \"$GH_TOKEN\"; then",
  "            echo \"::error title=Missing release setup::Add the repository Actions secret NIMI_REPOSITORY_ADMIN_TOKEN before publishing.\"",
  "            echo \"Create a fine-grained personal access token at https://github.com/settings/personal-access-tokens/new\"",
  "            echo \"Select the repository owner and only $GITHUB_REPOSITORY. Grant repository Administration: Read-only.\"",
  "            echo \"Save its value as NIMI_REPOSITORY_ADMIN_TOKEN at https://github.com/$GITHUB_REPOSITORY/settings/secrets/actions\"",
  "            echo \"Guide: https://github.com/nimiplatform/nimi/blob/main/app-tools/README.md#publishing-on-github\"",
  "            echo \"Then open this Actions run and choose Re-run failed jobs. Keep the existing tag.\"",
  "            exit 1",
  "          fi",
  "          if ! immutable=$(gh api \"repos/$GITHUB_REPOSITORY/immutable-releases\" --jq .enabled); then",
  "            echo \"::error title=Release settings inaccessible::Check token expiration, repository selection, Administration: Read-only, and any required organization approval.\"",
  "            exit 1",
  "          fi",
  "          if test \"$immutable\" != true; then",
  "            echo \"::error title=Immutable releases required::Enable release immutability in repository Settings > General > Releases, then re-run failed jobs.\"",
  "            exit 1",
  "          fi",
  '          protected=false',
  '          while read -r ruleset_id; do',
  '            ruleset=$(gh api "repos/$GITHUB_REPOSITORY/rulesets/$ruleset_id")',
  '            excluded=false',
  '            while read -r pattern; do',
  '              if [[ "refs/tags/$GITHUB_REF_NAME" == $pattern ]]; then excluded=true; break; fi',
  '            done < <(jq -r \'.conditions.ref_name.exclude[]?\' <<<"$ruleset")',
  '            if test "$excluded" = true; then continue; fi',
  "            if jq -e '(.conditions.ref_name.include | index(\"refs/tags/v*\")) != null and ([.rules[].type] | index(\"update\") != null and index(\"deletion\") != null)' <<<\"$ruleset\" >/dev/null; then",
  '              protected=true',
  '              break',
  '            fi',
  '          done < <(gh api "repos/$GITHUB_REPOSITORY/rulesets" --jq \'.[] | select(.target == "tag" and .enforcement == "active") | .id\')',
  "          if test \"$protected\" != true; then",
  "            echo \"::error title=Version tag protection required::Create an active tag ruleset for v* with Restrict updates and Restrict deletions in repository Settings > Rules > Rulesets.\"",
  "            echo \"After saving the ruleset, re-run failed jobs. Do not move or replace the existing tag.\"",
  "            exit 1",
  "          fi",
  '      - name: Resolve declared target matrix',
  '        id: matrix',
  '        shell: bash',
  '        run: |',
  "          matrix=$(jq -c '{include: [.targets[] | {target: ., runner: (if . == \"desktop-universal\" then \"ubuntu-latest\" elif . == \"windows-x86_64\" then \"windows-latest\" elif . == \"macos-aarch64\" then \"macos-15\" else error(\"unsupported target\") end)}]}' .nimi-targets.json)",
  '          test "$(jq \'.include | length\' <<<"$matrix")" -gt 0',
  '          echo "matrix=$matrix" >> "$GITHUB_OUTPUT"',
  '  build-target:',
  '    needs: prepare',
  '    runs-on: ${{ matrix.runner }}',
  '    permissions:',
  '      contents: read',
  '    strategy:',
  '      fail-fast: false',
  '      matrix: ${{ fromJSON(needs.prepare.outputs.matrix) }}',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0',
  '        with:',
  '          node-version: 24',
  '          package-manager-cache: false',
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
  '      - uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1',
  '        with:',
  '          name: nimi-app-${{ matrix.target }}',
  '          path: |',
  '            dist/nimi-app/*.nimiapp',
  '            dist/nimi-app/*.target.json',
  '            dist/nimi-app/*.app-info.json',
  '          if-no-files-found: error',
  '  attest-target:',
  "    if: github.event_name == 'push' && github.ref_type == 'tag'",
  '    needs: [prepare, build-target]',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: read',
  '      id-token: write',
  '      attestations: write',
  '      artifact-metadata: write',
  '    strategy:',
  '      fail-fast: false',
  '      matrix: ${{ fromJSON(needs.prepare.outputs.matrix) }}',
  '    steps:',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  '          name: nimi-app-${{ matrix.target }}',
  '          path: attest-assets',
  '      - uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4.2.2',
  '        with:',
  '          subject-path: attest-assets/*.nimiapp',
  '  aggregate:',
  '    needs: build-target',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '        with:',
  '          persist-credentials: false',
  '          submodules: recursive',
  '      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0',
  '        with:',
  '          node-version: 24',
  '          package-manager-cache: false',
  '      - run: corepack enable',
  '      - run: pnpm install --frozen-lockfile',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  '          pattern: nimi-app-*',
  '          path: dist/nimi-app',
  '          merge-multiple: true',
  '      - run: pnpm exec nimi-app pack --aggregate',
  '      - uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1',
  '        with:',
  '          name: nimi-app-release-candidate',
  '          path: |',
  '            dist/nimi-app/*.nimiapp',
  '            dist/nimi-app/*.target.json',
  '            dist/nimi-app/*.app-info.json',
  '            dist/nimi-app/*.candidate.json',
  '            dist/nimi-app/*-storefront-media.zip',
  '          if-no-files-found: error',
  '  release:',
  "    if: github.event_name == 'push' && github.ref_type == 'tag'",
  '    needs: [aggregate, attest-target]',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: write',
  '    steps:',
  '      - uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1',
  '        with:',
  '          name: nimi-app-release-candidate',
  '          path: release-assets',
  '      - name: Publish the immutable GitHub Release set',
  '        env:',
  '          GH_TOKEN: ${{ github.token }}',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          shopt -s nullglob',
  "          verify_release() {",
  "            local verification_log",
  "            verification_log=$(mktemp)",
  "            for attempt in 1 2 3 4 5 6; do",
  "              if gh release verify \"$GITHUB_REF_NAME\" --repo \"$GITHUB_REPOSITORY\" >\"$verification_log\" 2>&1; then",
  "                cat \"$verification_log\"",
  "                rm \"$verification_log\"",
  "                return 0",
  "              fi",
  "              cat \"$verification_log\"",
  "              if ! grep -q \"no attestations for tag\" \"$verification_log\" || test \"$attempt\" = 6; then",
  "                rm \"$verification_log\"",
  "                echo \"::error title=Release verification failed::Inspect the error above. A published immutable Release must not be replaced; re-run failed jobs after its proof is available.\"",
  "                return 1",
  "              fi",
  "              echo \"Waiting for GitHub to make the new immutable Release attestation available (attempt $attempt/6).\"",
  "              sleep 10",
  "            done",
  "          }",
  '          assets=(release-assets/*.nimiapp release-assets/*.app-info.json release-assets/*.candidate.json release-assets/*-storefront-media.zip)',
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

const appSourceCache = new Map();

function loadAppSource(resolvedModuleIds = []) {
  const cacheKey = resolvedModuleIds.join('\0');
  if (!appSourceCache.has(cacheKey)) {
    appSourceCache.set(cacheKey, resolveAppSource({ resolvedModuleIds }));
  }
  return appSourceCache.get(cacheKey);
}

function jsonFile(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sortedJsonValue(value) {
  if (Array.isArray(value)) return value.map(sortedJsonValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, sortedJsonValue(value[key])]),
  );
}

function canonicalJson(value) {
  return JSON.stringify(sortedJsonValue(value));
}

function slugify(input) {
  const normalized = String(input || DEFAULT_APP_ID)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || DEFAULT_APP_ID;
}

function normalizeExplicitAppId(input) {
  const raw = String(input || '');
  if (raw !== raw.trim() || raw !== raw.toLowerCase()) {
    throw new Error(`Invalid app id: ${input}`);
  }
  if (!isAppId(raw)) {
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
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(segment);
}

function normalizeExplicitPackageName(input) {
  const raw = String(input || '');
  const normalized = raw.trim();
  if (raw !== normalized) {
    throw new Error(`Invalid npm package name: ${input}`);
  }
  if (!normalized || normalized.length > 214 || /\s/.test(normalized)) {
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
  if (!value.trim() || value.length > 160 || /[\0\r\n]/.test(value)) {
    throw new Error('Display Name must be non-empty, at most 160 characters, and one line');
  }
  return value;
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

export const SUPPORTED_DESKTOP_CARRIERS = Object.freeze(['managed-web', 'native']);

function resolveDesktopCarrier(platform, carrier) {
  const normalized = String(carrier || '').trim();
  if (platform === 'web') {
    if (normalized) {
      throw new Error('--carrier is available only for desktop Apps');
    }
    return undefined;
  }
  const selected = normalized || 'managed-web';
  if (!SUPPORTED_DESKTOP_CARRIERS.includes(selected)) {
    throw new Error(`Unsupported desktop App carrier: ${selected} (expected managed-web or native)`);
  }
  return selected;
}

function buildAppIdentity(
  profile,
  appId,
  appTitle,
  version,
  packageName,
  author = '',
  accentPack = 'nimi-accent',
  features = undefined,
  featureResolver = resolveAppScaffoldFeatures,
  platform = 'desktop',
  carrier = undefined,
) {
  const resolvedPackageName = packageName || packageSafeName(appId);
  if (!['desktop', 'web'].includes(platform)) throw new Error(`Unsupported App platform: ${platform}`);
  const desktopCarrier = resolveDesktopCarrier(platform, carrier);
  const capabilityResolution = platform === 'web'
    ? resolveWebAppScaffoldFeatures(features, featureResolver)
    : resolveDesktopAppScaffoldFeatures(features, desktopCarrier, featureResolver);
  const identity = {
    appId,
    appTitle,
    platform,
    ...(desktopCarrier ? { carrier: desktopCarrier } : {}),
    version: normalizeAppVersion(version),
    profile,
    packageName: resolvedPackageName,
    cargoPackageName: `${cargoSafeNameFromPackageName(resolvedPackageName)}-shell`,
    nativeBundleIdentifier: nativeBundleIdentifierFromAppId(appId),
    appSlug: appSlugFromAppId(appId),
    rendererEntryId: `${appSlugFromAppId(appId)}-app`,
    accentPack: String(accentPack || '').trim() || 'nimi-accent',
    features: capabilityResolution.resolvedFeatureIds,
    appAccessItems: normalizeAppAccessItems(capabilityResolution.appAccessItems),
    capabilityResolution,
    devPort: deriveScaffoldDevPort(appId),
    appOwnedNamespace: appId,
    author: normalizeAuthor(author),
  };
  assertNonLabIdentity(identity);
  return identity;
}

function resolveProfile(options) {
  const profile = String(options.profile || '').trim() || 'standalone';
  if (!SUPPORTED_APP_SCAFFOLD_PROFILES.includes(profile)) {
    throw new Error(`Unsupported app scaffold profile: ${profile}`);
  }
  return profile;
}

function resolveAppScaffoldCreateInputWithResolver(
  { cwd, options = {} },
  featureResolver,
) {
  const profile = resolveProfile(options);
  const platform = options.platform || 'desktop';
  const carrier = resolveDesktopCarrier(platform, options.carrier);
  const appId = resolveAppId(options);
  const appTitle = normalizeDisplayName(options.title || options.name || DEFAULT_APP_TITLE);
  const version = normalizeAppVersion(options.version);
  const packageName = resolvePackageName(options, appId);
  const author = normalizeAuthor(options.author || '');
  const targetDir = path.resolve(cwd, String(options.dir || '').trim() || appId);
  const identity = buildAppIdentity(
    profile,
    appId,
    appTitle,
    version,
    packageName,
    author,
    options.accentPack,
    options.features,
    featureResolver,
    platform,
    carrier,
  );
  return Object.freeze({
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    ...(identity.carrier ? { carrier: identity.carrier } : {}),
    profile,
    appId,
    appTitle,
    version,
    packageName,
    author,
    accentPack: identity.accentPack,
    directFeatures: identity.capabilityResolution.directFeatureIds,
    resolvedModules: identity.capabilityResolution.resolvedModuleIds,
    features: identity.features,
    targetDir,
  });
}

export function resolveAppScaffoldCreateInput(input) {
  return resolveAppScaffoldCreateInputWithResolver(input, resolveAppScaffoldFeatures);
}

export function resolveAppScaffoldCandidateCreateInput(input) {
  return resolveAppScaffoldCreateInputWithResolver(input, resolveAppScaffoldCandidateFeatures);
}

function buildPackageJson(profile, versions, identity) {
  const dependencies = buildRuntimeDependencies(profile, versions, identity.capabilityResolution);
  const devDependencies = {
    '@electron/packager': versions.electronPackagerVersion,
    '@nimiplatform/app-tools': versions.appToolsVersion,
    '@nimiplatform/nimi-coding': versions.nimicodingVersion,
    '@tailwindcss/vite': versions.tailwindcssViteVersion,
    '@types/node': versions.nodeTypesVersion,
    '@types/react': versions.reactTypesVersion,
    '@types/react-dom': versions.reactDomTypesVersion,
    '@vitejs/plugin-react': versions.viteReactPluginVersion,
    electron: versions.electronVersion,
    esbuild: versions.esbuildVersion,
    pngjs: versions.pngjsVersion,
    tailwindcss: versions.tailwindcssVersion,
    typescript: versions.typescriptVersion,
    vite: versions.viteVersion,
    yaml: versions.yamlVersion,
  };
  for (const [name, version] of Object.entries(devDependencies)) {
    validateAppScaffoldNpmRegistryVersion(version, name);
  }
  const packageJson = {
    name: identity.packageName,
    version: identity.version,
    private: true,
    license: 'MIT',
    type: 'module',
    main: 'dist-electron/main.js',
    packageManager: versions.packageManager,
    pnpm: {
      onlyBuiltDependencies: ['electron', 'esbuild', 'protobufjs'],
    },
    scripts: {
      dev: 'nimi-app dev --shell electron',
      'dev:renderer': `vite --host 127.0.0.1 --port ${identity.devPort} --strictPort`,
      'dev:shell': 'nimi-app dev',
      'dev:electron': 'nimi-app dev --shell electron',
      init: 'nimi-app init',
      sync: 'nimi-app sync',
      check: 'nimi-app check',
      test: 'nimi-app test',
      'test:app': 'node --test test/*.test.mjs',
      'app:build': 'nimi-app build',
      pack: 'nimi-app pack',
      typecheck: 'tsc --noEmit',
      build: 'tsc --noEmit && vite build',
      'build:electron': 'tsc -p tsconfig.electron.json && node scripts/bundle-electron-preload.mjs',
      'build:electron:production': 'node scripts/clean-electron-production.mjs && pnpm run build && pnpm run build:electron && node scripts/package-electron-production.mjs',
      postinstall: 'install-electron --no',
      validate: 'node scripts/validate.mjs',
    },
    dependencies,
    devDependencies,
  };
  if (identity.author) {
    packageJson.author = identity.author;
  }
  if (identity.platform === 'web') return webPackage(packageJson);
  if (identity.carrier === 'managed-web') {
    const { main: _main, ...managedPkg } = packageJson;
    for (const name of ['@electron/packager', 'electron', 'esbuild', 'pngjs']) {
      delete managedPkg.devDependencies[name];
    }
    managedPkg.pnpm = { onlyBuiltDependencies: ['esbuild', 'protobufjs'] };
    managedPkg.scripts = {
      dev: 'nimi-app dev --shell electron',
      'dev:renderer': `vite --host 127.0.0.1 --port ${identity.devPort} --strictPort`,
      'dev:shell': 'nimi-app dev',
      init: 'nimi-app init',
      sync: 'nimi-app sync',
      check: 'nimi-app check',
      test: 'nimi-app test',
      'test:app': 'node --test test/*.test.mjs',
      'app:build': 'nimi-app build',
      pack: 'nimi-app pack',
      typecheck: 'tsc --noEmit',
      build: 'tsc --noEmit && vite build',
      validate: 'node scripts/validate.mjs',
    };
    return managedPkg;
  }
  return packageJson;
}

function buildRuntimeDependencies(profile, versions, capabilityResolution) {
  assertStandardNavigationKit(versions.kitVersion);
  const dependencies = {
    '@nimiplatform/sdk': versions.sdkVersion,
    '@nimiplatform/kit': versions.kitVersion,
    react: versions.reactVersion,
    'react-dom': versions.reactDomVersion,
  };
  for (const [name, version] of Object.entries(dependencies)) {
    validateAppScaffoldNpmRegistryVersion(version, name);
  }
  for (const [name, version] of Object.entries(capabilityResolution.npmDependencies)) {
    const resolvedVersion = resolveScaffoldVersionReference(version, versions, name);
    if (Object.hasOwn(dependencies, name) && dependencies[name] !== resolvedVersion) {
      throw new Error(`App scaffold base/module dependency version collision for ${name}`);
    }
    dependencies[name] = resolvedVersion;
  }
  return dependencies;
}

function resolveScaffoldVersionReference(value, versions, dependencyName) {
  if (typeof value !== 'string') throw new Error(`Invalid npm dependency version for ${dependencyName}`);
  const match = value.match(/^\$versions\.([A-Za-z][A-Za-z0-9]*)$/u);
  const resolved = match ? versions[match[1]] : value;
  if (typeof resolved !== 'string' || !resolved.trim()) {
    throw new Error(`Missing scaffold version source for ${dependencyName}: ${match?.[1] ?? 'inline'}`);
  }
  validateAppScaffoldNpmRegistryVersion(resolved, dependencyName);
  return resolved;
}

function targetIdentityMap(identity) {
  return {
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    packageName: identity.packageName,
    cargoPackageName: identity.cargoPackageName,
    appId: identity.appId,
    appTitle: identity.appTitle,
    appVersion: identity.version,
    appSlug: identity.appSlug,
    rendererEntryId: identity.rendererEntryId,
    accentPack: identity.accentPack,
    devPort: String(identity.devPort),
  };
}

function applyIdentityReplacement(content, manifest, target) {
  const replacements = new Map();
  for (const field of manifest.identityReplacementOrder) {
    if (field === 'rendererEntryId') {
      continue;
    }
    const from = manifest.sourceIdentity[field];
    const to = target[field];
    if (from === undefined || to === undefined) {
      throw new Error(`Identity replacement field missing: ${field}`);
    }
    // The starter intentionally shares some literals (for example packageName
    // and appSlug). The manifest order owns that ambiguity; replacement stays
    // single-pass so the selected target value is never processed again.
    if (replacements.has(from)) continue;
    replacements.set(from, to);
  }
  const sourceEntryId = manifest.sourceIdentity.rendererEntryId;
  const targetEntryId = target.rendererEntryId;
  if (sourceEntryId && targetEntryId) {
    replacements.set(`entry:${sourceEntryId}`, `entry:${targetEntryId}`);
  }
  const pattern = [...replacements.keys()]
    .sort((left, right) => right.length - left.length || left.localeCompare(right))
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('|');
  if (!pattern) return content;
  return content.replace(new RegExp(pattern, 'gu'), (value) => replacements.get(value));
}

export function assertIdentityNeutralProductSource(relativePath, content, manifest) {
  const forbidden = [
    'nativeBundleIdentifier',
    'packageName',
    'cargoPackageName',
    'appId',
    'appTitle',
    'appSlug',
    'rendererEntryId',
  ];
  for (const field of forbidden) {
    const value = manifest.sourceIdentity?.[field];
    if (typeof value === 'string' && value && content.includes(value)) {
      throw new Error(`Scaffold product source contains reserved Lab identity: ${relativePath}: ${field}`);
    }
  }
  if (/\bLab-only\b/u.test(content)) {
    throw new Error(`Scaffold product source contains a Lab-only marker: ${relativePath}`);
  }
}

function relativeModuleSpecifier(fromFile, toFile) {
  const relative = path.posix.relative(path.posix.dirname(fromFile), toFile);
  return relative.startsWith('.') ? relative : `./${relative}`;
}

export function rewriteMappedModuleSpecifiers(content, sourcePath, outputPath, mappings) {
  if (!/\.[cm]?[jt]sx?$/u.test(sourcePath)) return content;
  const pattern = /(\b(?:from|import)\s*(?:\(\s*)?)(['"])(\.\.?\/[^'"]+)\2(\s*\)?)/gu;
  return content.replace(pattern, (whole, prefix, quote, specifier, suffix) => {
    const resolvedSource = path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), specifier));
    const owner = mappings.find((mapping) => (
      resolvedSource === mapping.sourceRoot
      || resolvedSource.startsWith(`${mapping.sourceRoot}/`)
    ));
    if (!owner) {
      throw new Error(`Scaffold product import escapes resolved source ownership: ${sourcePath}: ${specifier}`);
    }
    const sourceSuffix = resolvedSource === owner.sourceRoot
      ? ''
      : resolvedSource.slice(owner.sourceRoot.length + 1);
    const resolvedTarget = sourceSuffix
      ? `${owner.targetRoot}/${sourceSuffix}`
      : owner.targetRoot;
    const rewritten = relativeModuleSpecifier(outputPath, resolvedTarget);
    return `${prefix}${quote}${rewritten}${quote}${suffix}`;
  });
}

function buildNimiAppManifest(identity) {
  return YAML.stringify({
    app_id: identity.appId,
    display_name: identity.appTitle,
    version: identity.version,
    profile: identity.profile,
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    manifest_role: 'submitted-input',
    app_access: identity.appAccessItems,
    capability_contract_refs: identity.capabilityResolution.capabilityContractRefs,
    required_standardized_feature_refs: identity.capabilityResolution.requiredStandardizedFeatureRefs,
    storage_policy: { kind: 'nimi-mediated-default' },
    ...(identity.platform !== 'web' && identity.carrier === 'managed-web' ? {
      desktop: {
        window: {
          title_bar_style: 'hidden',
        },
      },
    } : {}),
    metadata: {
      summary: '',
      icon: 'assets/app-icon.png',
      release_notes: 'RELEASE_NOTES.md',
    },
    local_development: identity.platform === 'web' ? { web: webDevelopmentInput(identity) } : {
      electron: { renderer_origin: `http://127.0.0.1:${identity.devPort}` },
    },
  }, { lineWidth: 0 });
}

function renderAppIdentityModule(identity) {
  return [
    `export const appId = ${JSON.stringify(identity.appId)};`,
    `export const appTitle = ${JSON.stringify(identity.appTitle)};`,
    `export const scaffoldProfile = ${JSON.stringify(identity.profile)} as const;`,
    `export const nativeBundleIdentifier = ${JSON.stringify(identity.nativeBundleIdentifier)};`,
    '',
  ].join('\n');
}

function escapeHtmlText(input) {
  return String(input)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderIdentitySensitiveStarterFile(relativePath, raw, manifest, identity) {
  if (relativePath === 'src/shell/auth/app-identity.ts') {
    return renderAppIdentityModule(identity);
  }
  if (relativePath === 'index.html') {
    return raw.split(manifest.sourceIdentity.appTitle).join(escapeHtmlText(identity.appTitle));
  }
  return applyIdentityReplacement(raw, manifest, targetIdentityMap(identity));
}

function applyProfileSeam(relativePath, content, profile, identity) {
  if (relativePath === 'nimi.app.yaml') {
    return buildNimiAppManifest(identity);
  }
  if (relativePath === 'README.md') {
    return content
      .replace(/Profile: `standalone`/, `Profile: \`${profile}\``)
      .replace(/<!-- carrier: (native|managed-web) -->\r?\n([\s\S]*?)<!-- end carrier -->\r?\n/gu,
        (_, carrier, section) => carrier === identity.carrier ? section : '');
  }
  if (identity.carrier === 'managed-web' && relativePath === 'src/capabilities/agent-center/index.tsx') {
    return [
      "import type { ComponentProps } from 'react';",
      "import { AppAgentCenterEntry } from '@nimiplatform/kit/features/agent-center';",
      '',
      '// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-019c',
      '// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-014a',
      "export function AgentCenterCapability(props: { readonly client: ComponentProps<typeof AppAgentCenterEntry>['client'] }) {",
      '  return (',
      '    <AppAgentCenterEntry',
      '      client={props.client}',
      '      hostMechanics={null}',
      "      language={globalThis.document?.documentElement.lang || 'en'}",
      '    />',
      '  );',
      '}',
      '',
    ].join('\n');
  }
  if (identity.carrier === 'managed-web' && relativePath === 'src/capabilities/agent-conversation/index.tsx') {
    return [
      "import { useEffect, useMemo, useRef, useState } from 'react';",
      "import { ArrowLeft, ChevronRight, MessagesSquare } from 'lucide-react';",
      "import { Avatar, Button, InlineAlert, LoadingSkeleton, Surface } from '@nimiplatform/kit/ui';",
      'import {',
      '  APP_CONVERSATION_ENTRY_COPY,',
      '  CanonicalComposer,',
      '  CanonicalTranscriptView,',
      '  createAppConversationEntrySession,',
      '  createBrowserAppConversationHostPort,',
      '  type AppConversationEntryClient,',
      '  type AppConversationEntrySession,',
      '  type AppConversationEntryState,',
      "} from '@nimiplatform/kit/features/chat';",
      '',
      '// @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-019c',
      '// @nimi-authority: rule.nimi.runtime.agent-participation.r093',
      '// Managed-web carrier keeps text conversation and omits microphone recording.',
      'export function AgentConversationCapability(props: { readonly client: AppConversationEntryClient }) {',
      "  const language = globalThis.document?.documentElement.lang || 'en';",
      "  const copy = useMemo(() => (language.trim().toLowerCase().startsWith('zh') ? APP_CONVERSATION_ENTRY_COPY.zh : APP_CONVERSATION_ENTRY_COPY.en), [language]);",
      '  const hostPort = useMemo(() => createBrowserAppConversationHostPort(), []);',
      '  const sessionRef = useRef<AppConversationEntrySession | null>(null);',
      '  const [state, setState] = useState<AppConversationEntryState | null>(null);',
      "  const [composerText, setComposerText] = useState('');",
      '',
      '  useEffect(() => {',
      '    const session = createAppConversationEntrySession({ client: props.client, hostPort });',
      '    sessionRef.current = session;',
      '    const unobserve = session.observe(setState);',
      '    void session.loadReferences();',
      '    return () => {',
      '      unobserve();',
      '      if (sessionRef.current === session) sessionRef.current = null;',
      '      void session.dispose();',
      '    };',
      '  }, [props.client, hostPort]);',
      '',
      '  useEffect(() => {',
      "    setComposerText('');",
      '  }, [state?.conversationAnchorId]);',
      '',
      '  const composerAdapter = useMemo(() => ({',
      '    submit: async ({ text }: { text: string; attachments: readonly never[] }) => {',
      '      const session = sessionRef.current;',
      '      if (!session || !text.trim()) return;',
      '      const requestId = `send_${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;',
      "      await session.send({ requestId, parts: [{ kind: 'text', text }] });",
      '      if (sessionRef.current !== session) return;',
      "      setComposerText((current) => (current === text ? '' : current));",
      '    },',
      '  }), []);',
      '',
      "  if (!state || state.status === 'idle' || state.status === 'loading-references' || state.status === 'opening' || state.status === 'failed' || state.status === 'stale') {",
      "    const opening = state?.status === 'opening';",
      '    return (',
      '      <Surface tone="panel" className="space-y-3 p-4" data-nimi-app-conversation-entry="true">',
      '        <h1 className="m-0 text-2xl font-semibold tracking-tight">{copy.title}</h1>',
      "        {!state || state.status === 'idle' || state.status === 'loading-references' || opening ? (",
      '          <LoadingSkeleton lines={2} label={opening ? copy.opening : copy.loadingReferences} />',
      '        ) : null}',
      '        {state?.error ? <InlineAlert tone="warning">{state.error}</InlineAlert> : null}',
      "        {state && (state.status === 'failed' || state.status === 'stale') ? (",
      '          <Button size="sm" tone="secondary" onClick={() => { void sessionRef.current?.loadReferences(); }}>',
      '            {state.selectedReference ? copy.reload : copy.retry}',
      '          </Button>',
      '        ) : null}',
      '      </Surface>',
      '    );',
      '  }',
      '',
      "  if (state.status === 'select-reference') {",
      '    return (',
      '      <Surface tone="panel" className="space-y-4 p-4" data-nimi-app-conversation-entry="true">',
      '        <header className="flex items-start gap-3">',
      '          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--nimi-surface-active)] text-[var(--nimi-action-primary-bg)]">',
      '            <MessagesSquare className="size-5" aria-hidden="true" />',
      '          </span>',
      '          <div className="min-w-0">',
      '            <h1 className="m-0 text-2xl font-semibold tracking-tight">{copy.title}</h1>',
      '            <p className="m-0 mt-1 text-sm text-[var(--nimi-text-secondary)]">{copy.description}</p>',
      '          </div>',
      '        </header>',
      '        {state.references.length === 0 ? (',
      '          <InlineAlert tone="warning">{copy.empty}</InlineAlert>',
      '        ) : (',
      '          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-2" data-nimi-app-conversation-selector="true">',
      '            {state.references.map((reference) => (',
      '              <Button',
      '                key={reference.agentHandle}',
      '                tone="secondary"',
      '                aria-label={`${reference.displayName} · ${copy.select}`}',
      '                className="min-h-14 min-w-0 justify-start px-3 text-left [&>span]:w-full [&>span]:justify-start"',
      '                onClick={() => { void sessionRef.current?.selectReference(reference.agentHandle); }}',
      '              >',
      '                <Avatar size="md" src={reference.avatarUrl || undefined} alt="" fallback={reference.displayName.slice(0, 1)} />',
      '                <span className="min-w-0 flex-1 truncate">{reference.displayName}</span>',
      '                <ChevronRight className="size-4 shrink-0 opacity-60" aria-hidden="true" />',
      '              </Button>',
      '            ))}',
      '          </div>',
      '        )}',
      '      </Surface>',
      '    );',
      '  }',
      '',
      "  if (state.status !== 'ready' || !state.selectedReference || !state.conversationAnchorId) {",
      '    return null;',
      '  }',
      '',
      '  const reference = state.selectedReference;',
      '  return (',
      '    <div className="h-full min-h-[28rem]" data-nimi-app-conversation-entry="true">',
      '      <Surface tone="panel" className="flex h-full min-h-[inherit] min-w-0 flex-col overflow-hidden">',
      '        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--nimi-border-subtle)] px-4 py-3">',
      '          <div className="flex min-w-0 items-center gap-3">',
      '            <Button size="sm" tone="ghost" onClick={() => { void sessionRef.current?.clearSelection(); }}>',
      '              <ArrowLeft className="size-4" aria-hidden="true" />{copy.back}',
      '            </Button>',
      '            <Avatar size="md" src={reference.avatarUrl || undefined} alt="" fallback={reference.displayName.slice(0, 1)} />',
      '            <h1 className="m-0 min-w-0 text-base font-semibold break-words">{reference.displayName}</h1>',
      '          </div>',
      '        </header>',
      '        {state.actionError ? <div className="px-4 py-2"><InlineAlert tone="warning">{state.actionError}</InlineAlert></div> : null}',
      '        <CanonicalTranscriptView',
      '          messages={state.messages}',
      '          copy={copy.chatCopy}',
      '          activeConversationId={state.conversationAnchorId}',
      '          agentAvatarUrl={reference.avatarUrl}',
      '          agentName={reference.displayName}',
      '          pendingFirstBeat={state.activeTurnId !== null}',
      '          emptyEyebrow={copy.transcriptEmptyEyebrow}',
      '          emptyTitle={copy.transcriptEmptyTitle}',
      '          emptyDescription={copy.transcriptEmptyDescription}',
      '          pendingStopLabel={copy.stopTurn}',
      '          onStopGenerating={() => { void sessionRef.current?.interrupt().catch(() => {}); }}',
      '          widthClassName="w-full max-w-[52rem]"',
      '          contentPaddingBottomClassName="pb-4"',
      '        />',
      '        <div className="shrink-0 border-t border-[var(--nimi-border-subtle)]">',
      '          <CanonicalComposer',
      '            adapter={composerAdapter}',
      '            text={composerText}',
      '            onTextChange={setComposerText}',
      '            placeholder={copy.composerPlaceholder}',
      '            sendLabel={copy.send}',
      '            widthClassName="w-full max-w-[52rem]"',
      '            layout="stacked"',
      '          />',
      '        </div>',
      '      </Surface>',
      '    </div>',
      '  );',
      '}',
      '',
    ].join('\n');
  }
  return content;
}

function buildDefaultStarterTemplateFiles(identity, profile) {
  const { baseDir, manifest } = loadDefaultStarterSource();
  const entries = identity.platform === 'web' ? manifest.files.filter(entry => WEB_BASE_TEMPLATE_PATHS.has(entry.path)) : manifest.files;
  return entries.map((entry) => {
    const raw = readDefaultStarterSourceFile(baseDir, entry.path);
    const identityApplied = renderIdentitySensitiveStarterFile(entry.path, raw, manifest, identity);
    return {
      path: entry.path,
      content: applyProfileSeam(entry.path, identityApplied, profile, identity),
      mutationClass: entry.class,
    };
  });
}

function buildCapabilitySliceFiles(identity, profile) {
  if (identity.capabilityResolution.modules.length === 0) return [];
  const { baseDir, manifest } = loadAppSource(identity.capabilityResolution.resolvedModuleIds);
  const mappings = identity.capabilityResolution.modules.flatMap((module) => (
    module.sourceMappings.map((mapping) => ({ ...mapping, ownerId: module.id }))
  ));
  const outputPaths = new Set();
  const files = [];
  for (const module of identity.capabilityResolution.modules) {
    for (const mapping of module.sourceMappings) {
      const sourcePrefix = `${mapping.sourceRoot}/`;
      const selected = manifest.files.filter((entry) => entry.path.startsWith(sourcePrefix));
      if (selected.length === 0) {
        throw new Error(`App scaffold module source is empty: ${module.id}: ${mapping.sourceRoot}`);
      }
      for (const entry of selected) {
        const suffix = entry.path.slice(sourcePrefix.length);
        const outputPath = `${mapping.targetRoot}/${suffix}`;
        if (outputPaths.has(outputPath)) {
          throw new Error(`App scaffold module output collision: ${outputPath}`);
        }
        outputPaths.add(outputPath);
        const raw = readAppSourceFile(baseDir, entry.path);
        assertIdentityNeutralProductSource(entry.path, raw, manifest);
        const rendered = rewriteMappedModuleSpecifiers(raw, entry.path, outputPath, mappings);
        files.push({
          path: outputPath,
          content: applyProfileSeam(outputPath, rendered, profile, identity),
          mutationClass: 'app-owned product code',
          ownerKind: 'module',
          ownerId: module.id,
        });
      }
    }
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function buildWorkbenchCoreFiles(identity, profile) {
  const { baseDir, manifest } = loadAppSource(identity.capabilityResolution.resolvedModuleIds);
  const sourcePrefix = `${WORKBENCH_CORE_SOURCE_ROOT}/`;
  const selected = manifest.files.filter((entry) => entry.path.startsWith(sourcePrefix));
  if (selected.length === 0) {
    throw new Error('Workbench core source is empty');
  }
  return selected.map((entry) => {
    const raw = readAppSourceFile(baseDir, entry.path);
    assertIdentityNeutralProductSource(entry.path, raw, manifest);
    return {
      path: entry.path,
      content: applyProfileSeam(entry.path, raw, profile, identity),
      mutationClass: 'app-owned product code',
      ownerKind: 'skeleton',
      ownerId: 'workbench-core',
    };
  }).sort((left, right) => left.path.localeCompare(right.path));
}

export function renderAppIdentityInput(identity) {
  return YAML.stringify({
    app_id: identity.appId,
    display_name: identity.appTitle,
    version: identity.version,
    npm_package_name: identity.packageName,
    cargo_package_name: identity.cargoPackageName,
    native_bundle_identifier: identity.nativeBundleIdentifier,
    package_author: identity.author || null,
    identity_role: 'scaffold-generated-authoring-input',
  }, { lineWidth: 0 });
}

export function renderAppBuildProfile(options = {}) {
  const identity = options.identity || null;
  if (identity?.platform === 'web') return YAML.stringify(webBuildProfile(), { lineWidth: 0 });
  if (identity?.carrier === 'managed-web') {
    const targets = options.targets || {
      'desktop-universal': {
        os: 'any',
        arch: 'any',
        build_command: 'pnpm run build',
        payload_path: 'dist/renderer',
        runtime_entry: 'payload/index.html',
      },
    };
    return YAML.stringify({
      build_profile_ref: 'managed-web-pnpm-vite',
      test_command: options.testCommand || 'pnpm run test:app',
      build_command: options.buildCommand || 'pnpm run build',
      output_path: 'dist/renderer',
      lockfile_path: 'pnpm-lock.yaml',
      lockfile_policy: LOCKFILE_POLICY,
      ci_install_command: 'pnpm install --frozen-lockfile',
      targets,
      profile_role: 'developer-workflow-input',
    }, { lineWidth: 0 });
  }
  const targets = options.targets || (identity ? {
    'windows-x86_64': {
      os: 'windows',
      arch: 'x86_64',
      build_command: 'pnpm run build:electron:production',
      payload_path: `dist-electron-package/${identity.cargoPackageName}-win32-x64`,
      runtime_entry: `payload/${identity.cargoPackageName}.exe`,
    },
    'macos-aarch64': {
      os: 'macos',
      arch: 'arm64',
      build_command: 'pnpm run build:electron:production',
      payload_path: `dist-electron-package/${identity.cargoPackageName}-darwin-arm64`,
      runtime_entry: `payload/${identity.cargoPackageName}.app/Contents/MacOS/${identity.cargoPackageName}`,
    },
  } : undefined);
  return YAML.stringify({
    build_profile_ref: 'electron-packager-pnpm-vite',
    test_command: options.testCommand || 'pnpm run test:app',
    build_command: options.buildCommand || 'pnpm run build:electron:production',
    output_path: 'dist-electron-package',
    lockfile_path: 'pnpm-lock.yaml',
    lockfile_policy: LOCKFILE_POLICY,
    ci_install_command: 'pnpm install --frozen-lockfile',
    ...(targets ? { targets } : {}),
    profile_role: 'developer-workflow-input',
  }, { lineWidth: 0 });
}

export function managedAppReleaseWorkflowSource() {
  return APP_RELEASE_WORKFLOW;
}

export function renderAppSubmissionInput(identity, options = {}) {
  const supportManifest = options.supportManifest || {
    diagnostics_bundle_fields: ['app_version', 'runtime_status'],
    redaction_rules: ['credentials'],
    user_visible_issue_categories: ['startup', 'runtime'],
    escalation_path: 'README.md#support',
    kill_switch_visibility: 'visible',
    recovery_instructions: 'Restart the App from Nimi. If the problem persists, reinstall the current admitted release.',
  };
  return YAML.stringify({
    app_id: identity.appId,
    display_name: identity.appTitle,
    version: identity.version,
    profile: identity.profile,
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    npm_package_name: identity.packageName,
    cargo_package_name: identity.cargoPackageName,
    native_bundle_identifier: identity.nativeBundleIdentifier,
    package_author: identity.author || null,
    submission_role: 'developer-submitted-input',
    capability_contract_refs: options.capabilityContractRefs || [],
    required_standardized_feature_refs: options.requiredStandardizedFeatureRefs || [],
    ...(options.aiProfileRecommendationRef ? { ai_profile_recommendation_ref: options.aiProfileRecommendationRef } : {}),
    storage_policy: options.storagePolicy || { kind: 'nimi-mediated-default' },
    ...(options.safetyProfile ? { safety_profile: options.safetyProfile } : {}),
    support_manifest: supportManifest,
    review_inputs: {
      manifest: 'nimi.app.yaml',
      build_profile: '.nimi/config/build-profile.yaml',
      scaffold_boundary: '.nimi/contracts/scaffold-boundary.yaml',
    },
    admission_truth: 'platform-owned-after-review',
  }, { lineWidth: 0 });
}

// The App's initial license keeps the template's license text and names the
// package author, or the App title when no author was given, as the holder.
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

export function renderScaffoldBoundary() {
  return YAML.stringify({
    scaffold_contract: 'P-SCAF',
    profile: 'standalone',
    public_admission_truth: 'not-generated',
    developer_release_input: 'candidate-only',
  }, { lineWidth: 0 });
}

function buildStructuredFiles(identity, profile, versions) {
  const templateLicense = readTemplateLicense();
  const files = [
    {
      path: '.gitignore',
      content: GENERATED_GITIGNORE,
      mutationClass: 'scaffold-managed glue',
    },
    {
      // Created once for the App to own; sync never rewrites it.
      path: 'LICENSE',
      content: renderInitialAppLicense(templateLicense, identity.author || identity.appTitle),
      mutationClass: 'app-owned product code',
    },
    {
      path: SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH,
      content: renderTemplateLicenseNotice(templateLicense),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'package.json',
      content: jsonFile(buildPackageJson(profile, versions, identity)),
      mutationClass: 'app-owned product code',
    },
    {
      path: '.github/workflows/nimi-app-release.yml',
      content: APP_RELEASE_WORKFLOW,
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: 'nimi.app.yaml',
      content: buildNimiAppManifest(identity),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: '.nimi/config/app-identity.yaml',
      content: renderAppIdentityInput(identity),
      mutationClass: 'scaffold-managed glue',
    },
    {
      path: '.nimi/config/build-profile.yaml',
      content: renderAppBuildProfile({ identity }),
      mutationClass: 'app-owned product code',
    },
    {
      path: '.nimi/admission/submission.yaml',
      content: renderAppSubmissionInput(identity, {
        capabilityContractRefs: identity.capabilityResolution.capabilityContractRefs,
        requiredStandardizedFeatureRefs: identity.capabilityResolution.requiredStandardizedFeatureRefs,
      }),
      mutationClass: 'app-owned product code',
    },
    {
      path: '.nimi/contracts/scaffold-boundary.yaml',
      content: renderScaffoldBoundary(),
      mutationClass: 'scaffold-managed glue',
    },
  ];
  if (identity.platform === 'web') {
    const webPaths = new Set(['.gitignore', 'LICENSE', SCAFFOLD_TEMPLATE_LICENSE_NOTICE_PATH, 'package.json', 'nimi.app.yaml', '.nimi/config/app-identity.yaml', '.nimi/config/build-profile.yaml', '.nimi/admission/submission.yaml', '.nimi/contracts/scaffold-boundary.yaml']);
    return files.filter(file => webPaths.has(file.path));
  }
  return files;
}

function buildIdentityMapping(identity, targetDir = '') {
  return {
    appId: identity.appId,
    displayName: identity.appTitle,
    version: identity.version,
    npmPackageName: identity.packageName,
    author: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    appSlug: identity.appSlug,
    rendererEntryId: identity.rendererEntryId,
    devPort: identity.devPort,
    devRendererOrigin: `${identity.platform === 'web' ? 'https' : 'http'}://127.0.0.1:${identity.devPort}`,
    appOwnedNamespace: identity.appOwnedNamespace,
    // Checkout location belongs to CLI diagnostics, not persisted identity.
    targetDir: null,
  };
}

function buildScaffoldIntent(identity, versions, targetDir = '') {
  return {
    intentVersion: SCAFFOLD_INTENT_VERSION,
    scaffoldVersion: SCAFFOLD_VERSION,
    initRequired: true,
    initCommand: 'pnpm exec nimi-app init',
    initOrder: ['nimi-app create', 'pnpm install', 'pnpm exec nimi-app init'],
    profile: identity.profile,
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    ...(identity.carrier === 'managed-web' ? { carrier: 'managed-web' } : {}),
    appId: identity.appId,
    appTitle: identity.appTitle,
    version: identity.version,
    packageName: identity.packageName,
    packageAuthor: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    accentPack: identity.accentPack,
    features: identity.features,
    directFeatures: identity.capabilityResolution.directFeatureIds,
    resolvedModules: identity.capabilityResolution.resolvedModuleIds,
    resolvedViews: identity.capabilityResolution.views,
    resolvedNavigation: identity.capabilityResolution.navigation,
    resolvedStyles: identity.capabilityResolution.styles,
    resolvedAssets: identity.capabilityResolution.assets,
    hostAdapterContracts: identity.capabilityResolution.hostAdapterContracts,
    appAccessItems: identity.appAccessItems,
    capabilityContractRefs: identity.capabilityResolution.capabilityContractRefs,
    requiredStandardizedFeatureRefs: identity.capabilityResolution.requiredStandardizedFeatureRefs,
    devPort: identity.devPort,
    appIdentity: buildIdentityMapping(identity, targetDir),
    dependencyMatrix: buildDependencyMatrix(identity.profile, versions, identity.capabilityResolution, identity.platform, identity.carrier),
    semantics: {
      role: 'app-scaffold-init-input',
      authority: 'app-tools-orchestration-input-not-platform-admission',
      nimicodingProjectionOwner: '@nimiplatform/nimi-coding',
    },
  };
}

function buildScaffoldIntentFile(identity, versions, targetDir = '') {
  return {
    path: SCAFFOLD_INTENT_PATH,
    content: jsonFile(buildScaffoldIntent(identity, versions, targetDir)),
    mutationClass: 'scaffold-managed glue',
    ownerKind: 'scaffold-state',
    ownerId: 'intent',
  };
}

function withFileOwner(files, ownerKind, ownerId) {
  return files.map((file) => ({
    ...file,
    ownerKind: file.ownerKind ?? ownerKind,
    ownerId: file.ownerId ?? ownerId,
  }));
}

function buildScaffoldFiles(identity, versions) {
  return [
    ...withFileOwner(
      buildStructuredFiles(identity, identity.profile, versions),
      'carrier',
      'structured',
    ),
    ...withFileOwner(
      buildDefaultStarterTemplateFiles(identity, identity.profile),
      'carrier',
      'default-starter',
    ),
    ...withFileOwner(buildDefaultStarterFiles(identity), 'generated-glue', 'composition'),
    ...buildWorkbenchCoreFiles(identity, identity.profile),
    ...buildCapabilitySliceFiles(identity, identity.profile),
  ];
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

function buildDependencyMatrix(profile, versions, capabilityResolution, platform = 'desktop', carrier = 'native') {
  const matrix = {
    npm: {
      '@nimiplatform/app-tools': versions.appToolsVersion,
      '@nimiplatform/nimi-coding': versions.nimicodingVersion,
      ...buildRuntimeDependencies(profile, versions, capabilityResolution),
      typescript: versions.typescriptVersion,
      vite: versions.viteVersion,
      tailwindcss: versions.tailwindcssVersion,
      '@tailwindcss/vite': versions.tailwindcssViteVersion,
      '@vitejs/plugin-react': versions.viteReactPluginVersion,
      '@electron/packager': versions.electronPackagerVersion,
      electron: versions.electronVersion,
      esbuild: versions.esbuildVersion,
      pngjs: versions.pngjsVersion,
      yaml: versions.yamlVersion,
    },
    toolchain: {
      node: '>=24',
      pnpm: versions.packageManager.replace(/^pnpm@/u, ''),
    },
  };
  if (platform === 'web') return webDependencyMatrix(matrix);
  if (carrier === 'managed-web') {
    for (const name of ['@electron/packager', 'electron', 'esbuild', 'pngjs']) {
      delete matrix.npm[name];
    }
  }
  return matrix;
}

function buildScaffoldLock(identity, versions, files, targetDir = '') {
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
    const digest = hashScaffoldManagedContent(file.path, file.content);
    if (mutationClass === 'app-owned product code') {
      appOwnedInitialHashes[file.path] = {
        class: mutationClass,
        sha256: digest,
      };
      continue;
    }
    managedFileHashes[file.path] = {
      class: mutationClass,
      sha256: digest,
    };
  }

  return {
    lockVersion: SCAFFOLD_LOCK_VERSION,
    scaffoldVersion: SCAFFOLD_VERSION,
    profile: identity.profile,
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    ...(identity.carrier === 'managed-web' ? { carrier: 'managed-web' } : {}),
    appId: identity.appId,
    appTitle: identity.appTitle,
    version: identity.version,
    packageName: identity.packageName,
    packageAuthor: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    accentPack: identity.accentPack,
    appAccessItems: identity.appAccessItems,
    capabilityContractRefs: identity.capabilityResolution.capabilityContractRefs,
    requiredStandardizedFeatureRefs: identity.capabilityResolution.requiredStandardizedFeatureRefs,
    features: identity.features,
    directFeatures: identity.capabilityResolution.directFeatureIds,
    resolvedModules: identity.capabilityResolution.resolvedModuleIds,
    resolvedViews: identity.capabilityResolution.views,
    resolvedNavigation: identity.capabilityResolution.navigation,
    resolvedStyles: identity.capabilityResolution.styles,
    resolvedAssets: identity.capabilityResolution.assets,
    hostAdapterContracts: identity.capabilityResolution.hostAdapterContracts,
    appIdentity: buildIdentityMapping(identity, targetDir),
    managedFileTaxonomy: {
      packageOwnedProjection: normalizePathList(taxonomy['package-owned projection']),
      scaffoldManagedGlue: normalizePathList(taxonomy['scaffold-managed glue']),
      appOwnedProductCode: normalizePathList(taxonomy['app-owned product code']),
    },
    managedFileHashes,
    appOwnedInitialHashes,
    dependencyMatrix: buildDependencyMatrix(identity.profile, versions, identity.capabilityResolution, identity.platform, identity.carrier),
    semantics: {
      initRole: 'developer-scaffold-initialization-after-install',
      nimicodingProjectionOwner: '@nimiplatform/nimi-coding',
      nimicodingApplyCommand: 'pnpm exec nimicoding sync --apply --json',
      nimicodingCheckCommand: 'pnpm exec nimicoding sync --check --json',
      syncAndCheckRole: 'developer-scaffold-maintenance-only',
      lockfilePolicy: LOCKFILE_POLICY,
      ignoredVerificationArtifacts: ['dist/'],
      capabilityComposition: 'base-plus-selected-dependency-closure',
    },
  };
}

function buildAppScaffoldSnapshotWithResolver(
  { profile, platform = 'desktop', carrier = undefined, versions, appId, appTitle, version = DEFAULT_APP_VERSION, packageName, author, accentPack, features, targetDir = '' },
  featureResolver,
) {
  const identity = buildAppIdentity(
    profile,
    appId,
    appTitle,
    version,
    packageName,
    author,
    accentPack,
    features,
    featureResolver,
    platform,
    carrier,
  );
  const createFiles = [
    ...buildScaffoldFiles(identity, versions),
    buildScaffoldIntentFile(identity, versions, targetDir),
  ];
  validateScaffoldFileOwnership(createFiles);
  const guidanceFiles = lifecycleSkillFiles();
  const filesWithoutLock = [...createFiles, ...guidanceFiles];
  const lock = buildScaffoldLock(identity, versions, filesWithoutLock, targetDir);
  const initFiles = [
    ...guidanceFiles,
    {
      path: SCAFFOLD_LOCK_PATH,
      content: jsonFile(lock),
      mutationClass: 'scaffold-managed glue',
      ownerKind: 'scaffold-state',
      ownerId: 'lock',
    },
  ];
  const allFiles = [
    ...createFiles,
    ...initFiles,
  ];
  const filesByPath = validateScaffoldFileOwnership(allFiles);
  return {
    appId: identity.appId,
    appTitle: identity.appTitle,
    version: identity.version,
    profile: identity.profile,
    ...(identity.platform === 'web' ? { platform: 'web' } : {}),
    ...(identity.carrier ? { carrier: identity.carrier } : {}),
    packageName: identity.packageName,
    packageAuthor: identity.author || null,
    cargoPackageName: identity.cargoPackageName,
    nativeBundleIdentifier: identity.nativeBundleIdentifier,
    features: identity.features,
    files: allFiles,
    createFiles,
    initFiles,
    filesWithoutLock,
    lock,
    filesByPath,
  };
}

export function buildAppScaffoldSnapshot(input) {
  return buildAppScaffoldSnapshotWithResolver(input, resolveAppScaffoldFeatures);
}

export function buildAppScaffoldCandidateSnapshot(input) {
  return buildAppScaffoldSnapshotWithResolver(input, resolveAppScaffoldCandidateFeatures);
}

export function buildAppScaffoldSnapshotFromIntent({ intent, versions, targetDir = '', allowDerivedAppAccessDrift = false, refreshDerived = false, refreshInitialDependencies = false }) {
  if (intent?.intentVersion !== SCAFFOLD_INTENT_VERSION) {
    throw new Error(`Unsupported scaffold intent version: ${String(intent?.intentVersion || 'missing')}`);
  }
  if (intent?.scaffoldVersion !== SCAFFOLD_VERSION) {
    throw new Error(`Unsupported scaffold intent version source: ${String(intent?.scaffoldVersion || 'missing')}`);
  }
  if (!SUPPORTED_APP_SCAFFOLD_PROFILES.includes(intent?.profile)) {
    throw new Error(`Unsupported scaffold profile: ${String(intent?.profile || 'missing')}`);
  }
  const canonicalTargetDir = targetDir || intent?.appIdentity?.targetDir || '';
  const platform = intent.platform || 'desktop';
  const carrier = platform === 'web' ? undefined : (intent.carrier || 'native');
  const snapshot = buildAppScaffoldSnapshotWithResolver({
    profile: intent.profile,
    platform,
    carrier,
    versions,
    appId: intent.appId,
    appTitle: intent.appTitle,
    version: intent.version,
    packageName: intent.packageName,
    author: intent.packageAuthor || '',
    accentPack: intent.accentPack || 'nimi-accent',
    features: intent.directFeatures,
    targetDir: canonicalTargetDir,
  }, resolveAppScaffoldIntentFeatures);
  const expectedIntent = JSON.parse(snapshot.filesByPath.get(SCAFFOLD_INTENT_PATH).content);
  // @nimi-authority: rule.nimi.platform.app-ecosystem.p-scaf-018c
  const immutableInputs = new Set(['intentVersion', 'scaffoldVersion', 'initRequired', 'initCommand', 'initOrder', 'profile', 'platform', 'carrier', 'appId', 'appTitle', 'version', 'packageName', 'packageAuthor', 'cargoPackageName', 'nativeBundleIdentifier', 'accentPack', 'directFeatures', 'devPort', 'semantics']);
  if (canonicalJson(Object.keys(intent).sort()) !== canonicalJson(Object.keys(expectedIntent).sort())) {
    throw new Error('Scaffold intent fields do not match the current canonical resolved intent');
  }
  // A compatible creator patch may have different dependency defaults. Its
  // historical matrix never supplies executable glue or new dependency values.
  let comparableIntent = intent;
  if (refreshDerived) {
    comparableIntent = Object.fromEntries(Object.entries(expectedIntent).map(([key, value]) => [key, immutableInputs.has(key) ? intent[key] : value]));
  } else if (refreshInitialDependencies) {
    const historical = intent.dependencyMatrix?.npm;
    const current = expectedIntent.dependencyMatrix.npm;
    if (canonicalJson(Object.keys(historical ?? {}).sort()) !== canonicalJson(Object.keys(current).sort())) {
      throw new Error('Scaffold creator dependencies differ from the current contract. Initialize with the original creator, then sync.');
    }
    for (const [name, spec] of Object.entries(historical)) validateAppScaffoldNpmRegistryVersion(spec, name);
    comparableIntent = { ...intent, dependencyMatrix: { ...intent.dependencyMatrix, npm: current } };
  } else if (allowDerivedAppAccessDrift) {
    comparableIntent = { ...intent, appAccessItems: expectedIntent.appAccessItems };
  }
  if (canonicalJson(comparableIntent) !== canonicalJson(expectedIntent)) {
    throw new Error('Scaffold intent does not match the current canonical resolved intent');
  }
  return snapshot;
}

function buildAppScaffoldCreatePlanWithResolver(
  { cwd, options = {}, versions, topology = null },
  featureResolver,
) {
  const resolvedInput = resolveAppScaffoldCreateInputWithResolver({ cwd, options }, featureResolver);
  const snapshot = buildAppScaffoldSnapshotWithResolver({
    profile: resolvedInput.profile,
    platform: resolvedInput.platform || 'desktop',
    carrier: resolvedInput.carrier,
    versions,
    appId: resolvedInput.appId,
    appTitle: resolvedInput.appTitle,
    version: resolvedInput.version,
    packageName: resolvedInput.packageName,
    author: resolvedInput.author,
    accentPack: resolvedInput.accentPack,
    features: resolvedInput.directFeatures,
    targetDir: resolvedInput.targetDir,
  }, featureResolver);
  return Object.freeze({
    resolvedInput,
    snapshot,
    preview: Object.freeze({
      targetDir: resolvedInput.targetDir,
      profile: resolvedInput.profile,
      ...(resolvedInput.carrier ? { carrier: resolvedInput.carrier } : {}),
      identity: snapshot.lock.appIdentity,
      directFeatures: snapshot.lock.directFeatures,
      resolvedModules: snapshot.lock.resolvedModules,
      resolvedViews: snapshot.lock.resolvedViews,
      resolvedNavigation: snapshot.lock.resolvedNavigation,
      resolvedStyles: snapshot.lock.resolvedStyles,
      resolvedAssets: snapshot.lock.resolvedAssets,
      hostAdapterContracts: snapshot.lock.hostAdapterContracts,
      npmDependencies: snapshot.lock.dependencyMatrix.npm,
      appAccessItems: snapshot.lock.appAccessItems,
      topology,
    }),
  });
}

export function buildAppScaffoldCreatePlan(input) {
  return buildAppScaffoldCreatePlanWithResolver(input, resolveAppScaffoldFeatures);
}

export function buildAppScaffoldCandidateCreatePlan(input) {
  return buildAppScaffoldCreatePlanWithResolver(input, resolveAppScaffoldCandidateFeatures);
}

export function createAppScaffold(input) {
  const { cwd, options, versions, createFileTree, ensureDirEmptyOrMissing } = input;
  const plan = input.plan || buildAppScaffoldCreatePlan({ cwd, options, versions });
  const { targetDir, profile } = plan.resolvedInput;
  const { snapshot } = plan;
  ensureDirEmptyOrMissing(targetDir);
  // Resolution, source collection and every structured serialization complete
  // before a missing target directory is materialized.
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
    preview: plan.preview,
  };
  if (!options.silent) {
    process.stdout.write(`[nimi-app] created ${profile} app scaffold at ${targetDir}\n`);
    const next = plan.resolvedInput.platform === 'web'
      ? 'Run pnpm install, fill in your registered origin, redirect_uri and client_id in nimi.app.yaml, then run pnpm run init.'
      : 'pnpm install && pnpm run init';
    process.stdout.write(`[nimi-app] next: ${next}\n`);
  }
  return payload;
}

export function createAppScaffoldCandidate(input) {
  const plan = input.plan || buildAppScaffoldCandidateCreatePlan(input);
  return createAppScaffold({ ...input, plan });
}

export const APP_AUTHOR_DECLARATION_FIELDS = Object.freeze(['desktop', 'metadata', 'app_access', 'capability_contract_refs', 'required_standardized_feature_refs', 'storage_policy', 'safety_profile', 'public_slug']);

// Source configuration is editable; existing scaffold checks still cover identity and carrier fields.
export function hashScaffoldManagedContent(relativePath, content) {
  if (relativePath !== 'nimi.app.yaml') return hashScaffoldContent(content);
  const manifest = YAML.parse(content.toString());
  for (const field of APP_AUTHOR_DECLARATION_FIELDS) delete manifest[field];
  if (manifest.local_development) delete manifest.local_development.web;
  if (manifest.local_development) delete manifest.local_development.mobile;
  return hashScaffoldContent(YAML.stringify(manifest, { lineWidth: 0 }));
}
