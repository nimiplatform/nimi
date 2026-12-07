import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { spawnSyncCommand } from './lib/command-runner.mjs';
import {
  BASELINE_IMAGE_PATH,
  PRE_V1_FREEZE_SOURCE_KIND,
  PRE_V1_FREEZE_TAG,
  WIRE_SOURCE_TAG,
  baselineSourceTag,
  baselineSourceTags,
  breakingFindings,
  buildWireImage,
  buildWireImageFromCommit,
  classifyFindings,
  readBaselineRecord,
  requireBuf,
  resolveBuf,
  sha256,
  validateBaselineRecord,
  verifyBaselineProvenance,
  verifyMigrationReferences,
  withTempDir,
} from './lib/proto-wire-baseline.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselineImage = path.join(repoRoot, BASELINE_IMAGE_PATH);
const buf = resolveBuf();
// The proto CI lane sets this so a missing buf fails instead of skipping.
const bufSkip = !buf && process.env.NIMI_PROTO_GATE_REQUIRE_BUF !== '1' ? 'buf is not installed' : false;

const migration = { file: 'sdks/typescript/CHANGELOG.md', heading: '0.20.0' };
const finding = { rule: 'FIELD_NO_DELETE', path: 'runtime/v1/ai.proto', message: 'Previously present field "3" with name "a" on message "B" was deleted.' };

function committedRecord() {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'runtime/proto/runtime-v1.baseline.json'), 'utf8'));
}

function publishedRecordFixture() {
  const base = committedRecord();
  return {
    ...base,
    source: {
      tag: 'sdk/v0.15.0',
      commit: '13cd898b748e419f07647a7d44f96ae078b1e19e', // pragma: allowlist secret -- public git tag commit SHA
      publishedArtifacts: ['npm:@nimiplatform/sdk@0.15.0'],
    },
  };
}

// Mutates a copy of the repository proto; every edit must actually apply.
function withEditedProto(edits, callback) {
  return withTempDir('nimi-proto-fixture-', (dir) => {
    const protoDir = path.join(dir, 'proto');
    fs.cpSync(path.join(repoRoot, 'proto'), protoDir, { recursive: true });
    for (const { file, from, to } of edits) {
      const target = path.join(protoDir, file);
      const source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
      assert.ok(source.includes(from), `fixture edit target is missing from ${file}: ${from}`);
      fs.writeFileSync(target, source.replace(from, to));
    }
    return callback(protoDir, dir);
  });
}

test('the committed baseline record validates with zero declaredBreaking and a matching image digest', () => {
  const record = readBaselineRecord(repoRoot);
  assert.equal(record.source.kind, PRE_V1_FREEZE_SOURCE_KIND);
  assert.match(baselineSourceTag(record), PRE_V1_FREEZE_TAG);
  assert.deepEqual(baselineSourceTags(record), [record.source.tag, record.source.previousTag]);
  assert.match(record.source.previousTag, WIRE_SOURCE_TAG);
  assert.ok(record.refresh.breakingFromPrevious.length > 0, 'pre-v1 freeze must record real breakingFromPrevious findings');
  assert.deepEqual(record.declaredBreaking, []);
  assert.equal(record.image.sha256, sha256(fs.readFileSync(baselineImage)));
  verifyMigrationReferences(repoRoot, record.declaredBreaking.map((entry) => entry.migration));
});

test('record validation rejects malformed pre-v1 freeze, published-tag, and declaration records', () => {
  const rejectCommitted = (mutate, pattern) => {
    const record = committedRecord();
    mutate(record);
    assert.throws(() => validateBaselineRecord(record), pattern);
  };
  const rejectPublished = (mutate, pattern) => {
    const record = publishedRecordFixture();
    mutate(record);
    assert.throws(() => validateBaselineRecord(record), pattern);
  };

  rejectCommitted((record) => { record.source.tag = 'v1-freeze'; }, /source\.tag is invalid/u);
  rejectCommitted((record) => { record.source.tag = 'sdk/v0.15.0'; }, /source\.tag is invalid/u);
  rejectCommitted((record) => { record.source.commit = 'HEAD'; }, /source\.commit is invalid/u);
  rejectCommitted((record) => { record.source.previousTag = 'v0.15.0'; }, /source\.previousTag is invalid/u);
  rejectCommitted((record) => { record.source.previousCommit = 'HEAD'; }, /source\.previousCommit is invalid/u);
  rejectCommitted((record) => { record.source.reason = ''; }, /source\.reason/u);
  rejectCommitted((record) => { record.source.extra = true; }, /must contain exactly/u);
  rejectCommitted((record) => { record.refresh.adjudication = ''; }, /refresh\.adjudication/u);
  rejectCommitted((record) => { record.image.format = 'buf-image'; }, /image\.format/u);
  rejectCommitted((record) => { record.extra = true; }, /must contain exactly/u);
  rejectCommitted((record) => { record.declaredBreaking = [{ ...finding, reason: 'r' }]; }, /must contain exactly/u);
  rejectCommitted((record) => { record.declaredBreaking = [{ ...finding, reason: '', migration }]; }, /reason/u);
  rejectCommitted((record) => {
    record.declaredBreaking = [{ ...finding, reason: 'r', migration }, { ...finding, reason: 'again', migration }];
  }, /duplicates/u);
  rejectCommitted((record) => {
    record.declaredBreaking = [{ ...finding, reason: 'r', migration: { file: 'README.md', heading: 'x' } }];
  }, /migration\.file is invalid/u);

  rejectPublished((record) => { record.source.tag = 'v0.15.0'; }, /source\.tag is invalid/u);
  rejectPublished((record) => { record.source.tag = 'app-tools/v0.7.5'; }, /source\.tag is invalid/u);
  rejectPublished((record) => { record.source.commit = 'HEAD'; }, /source\.commit is invalid/u);
  rejectPublished((record) => { record.source.publishedArtifacts = []; }, /publishedArtifacts/u);
  rejectPublished((record) => { record.source.publishedArtifacts = ['@nimiplatform/sdk@0.15.0']; }, /publishedArtifacts\[0\] is invalid/u);
});

test('every finding needs a declaration and every declaration needs a finding', () => {
  const other = { ...finding, message: 'Previously present RPC "X" on service "Y" was deleted.', rule: 'RPC_NO_DELETE' };
  const declaration = { ...finding, reason: 'r', migration };
  assert.deepEqual(classifyFindings([finding], [declaration]), { declared: [finding], undeclared: [], stale: [] });
  assert.deepEqual(classifyFindings([finding, other], [declaration]).undeclared, [other]);
  assert.deepEqual(classifyFindings([], [declaration]).stale, [declaration]);
  // Line numbers move with ordinary edits and never decide the match.
  assert.equal(classifyFindings([{ ...finding, line: 42 }], [declaration]).undeclared.length, 0);
  const windows = { ...finding, path: 'runtime\\v1\\ai.proto' };
  assert.deepEqual(classifyFindings([windows], [declaration]), { declared: [windows], undeclared: [], stale: [] });
  assert.equal(classifyFindings([{ ...windows, path: 'runtime\\v1\\different.proto' }], [declaration]).undeclared.length, 1);
  assert.equal(classifyFindings([{ ...windows, message: 'A different removal' }], [declaration]).undeclared.length, 1);
});

test('a declared break must point at an existing migration heading', () => {
  withTempDir('nimi-proto-migration-', (dir) => {
    fs.mkdirSync(path.join(dir, 'sdks', 'typescript'), { recursive: true });
    fs.writeFileSync(path.join(dir, migration.file), '# SDK migration notes\n\n## 0.20.0\n\n- Removed.\n');
    verifyMigrationReferences(dir, [migration]);
    assert.throws(() => verifyMigrationReferences(dir, [{ ...migration, heading: '0.21.0' }]), /heading "0\.21\.0" is missing/u);
    assert.throws(() => verifyMigrationReferences(dir, [{ file: 'kit/CHANGELOG.md', heading: 'x' }]), /does not exist/u);
  });
});

test('deleting finalized v1 contracts fails against the frozen baseline', { skip: bufSkip }, () => {
  const tool = requireBuf(buf);
  const edits = [
    { file: 'runtime/v1/ai.proto', from: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n', to: '' },
    { file: 'runtime/v1/ai.proto', from: '  rpc OpenVideoSession(OpenVideoSessionRequest) returns (OpenVideoSessionResponse);\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  string expected_selection_revision = 4;\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  string wire_dialect = 2;\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  string provider_binding_id = 5;\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  CapabilityFieldMode lyrics_mode = 1;\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  optional uint32 max_reference_duration_seconds = 11;\n', to: '' },
    { file: 'runtime/v1/capability_configuration.proto', from: '  bool supports_live_discovery = 7;\n', to: '' },
    { file: 'runtime/v1/common.proto', from: '  MediaInputRole role = 1;\n', to: '' },
    { file: 'runtime/v1/common.proto', from: '  RejectionLayer layer = 1;\n', to: '' },
    { file: 'runtime/v1/external_executor.proto', from: '  EXTERNAL_COMFY_VALUE_TYPE_VIDEO_REF = 6;\n', to: '' },
  ];
  const findings = withEditedProto(edits, (protoDir) => breakingFindings({ buf: tool, protoDir, againstImage: baselineImage }));
  const undeclared = classifyFindings(findings, committedRecord().declaredBreaking).undeclared;
  assert.deepEqual(undeclared.map(({ rule, path: file }) => `${rule} ${file.replaceAll('\\', '/')}`).sort(), [
    'ENUM_VALUE_NO_DELETE runtime/v1/ai.proto',
    'ENUM_VALUE_NO_DELETE runtime/v1/external_executor.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/capability_configuration.proto',
    'FIELD_NO_DELETE runtime/v1/common.proto',
    'FIELD_NO_DELETE runtime/v1/common.proto',
    'RPC_NO_DELETE runtime/v1/ai.proto',
  ]);
  for (const symbol of [
    '"expected_selection_revision"',
    '"wire_dialect"',
    '"provider_binding_id"',
    '"lyrics_mode"',
    '"max_reference_duration_seconds"',
    '"supports_live_discovery"',
    '"role"',
    '"layer"',
    '"OpenVideoSession"',
  ]) {
    assert.ok(findings.some((item) => item.message.includes(symbol)), `expected breaking finding mentioning ${symbol}`);
  }
});

test('unchanged and additive proto passes against the frozen baseline', { skip: bufSkip }, () => {
  const tool = requireBuf(buf);
  const check = (findings) => {
    const result = classifyFindings(findings, committedRecord().declaredBreaking);
    assert.deepEqual(result.undeclared, []);
    assert.deepEqual(result.stale, []);
  };
  check(breakingFindings({ buf: tool, protoDir: path.join(repoRoot, 'proto'), againstImage: baselineImage }));
  const additive = [
    { file: 'runtime/v1/ai.proto', from: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n', to: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n  SCENARIO_TYPE_GATE_FIXTURE = 999;\n' },
  ];
  check(withEditedProto(additive, (protoDir) => breakingFindings({ buf: tool, protoDir, againstImage: baselineImage })));
});

test('source that does not compile fails instead of producing findings', { skip: bufSkip }, () => {
  const tool = requireBuf(buf);
  const broken = [{ file: 'runtime/v1/common.proto', from: 'syntax = "proto3";', to: 'syntax = "proto3";\nmessage GateFixture {' }];
  assert.throws(
    () => withEditedProto(broken, (protoDir) => breakingFindings({ buf: tool, protoDir, againstImage: baselineImage })),
    /proto source does not compile/u,
  );
});

test('provenance verification validates the immutable pre-v1 freeze chain and rejects tampered or self-stamped images', { skip: bufSkip }, () => {
  const tool = requireBuf(buf);
  const record = readBaselineRecord(repoRoot);
  verifyBaselineProvenance({ repoRoot, record, buf: tool });

  const differentCommit = 'f31cf8fd802acb46fbcc6bbd9cce60dbfc7693c1'; // pragma: allowlist secret -- historical git commit SHA
  assert.throws(
    () => verifyBaselineProvenance({ repoRoot, record: { ...record, source: { ...record.source, commit: differentCommit } }, buf: tool }),
    /not the recorded freeze commit/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({ repoRoot, record: { ...record, source: { ...record.source, commit: '0'.repeat(40) } }, buf: tool }),
    /not the recorded freeze commit/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({ repoRoot, record: { ...record, source: { ...record.source, tag: 'proto/v1-freeze-deadbeef' } }, buf: tool }),
    /is not available locally; fetch it/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({ repoRoot, record: { ...record, source: { ...record.source, previousCommit: '0'.repeat(40) } }, buf: tool }),
    /not the recorded previous published commit/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({ repoRoot, record: { ...record, source: { ...record.source, previousTag: 'sdk/v999.0.0' } }, buf: tool }),
    /is not available locally; fetch it/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({
      repoRoot,
      record: { ...record, refresh: { ...record.refresh, previous: { ...record.refresh.previous, imageSha256: '0'.repeat(64) } } },
      buf: tool,
    }),
    /refresh\.previous\.imageSha256 does not match the wire published at/u,
  );
  assert.throws(
    () => verifyBaselineProvenance({
      repoRoot,
      record: { ...record, refresh: { ...record.refresh, breakingFromPrevious: [] } },
      buf: tool,
    }),
    /refresh\.breakingFromPrevious \(0 recorded\) does not match/u,
  );
  withTempDir('nimi-proto-digest-', (dir) => {
    const imagePath = path.join(dir, 'copy.binpb');
    fs.writeFileSync(imagePath, Buffer.concat([fs.readFileSync(baselineImage), Buffer.from([0])]));
    assert.throws(() => verifyBaselineProvenance({ repoRoot, record, buf: tool, imagePath }), /does not match the sha256/u);
  });
  // Self-stamping an uncommitted edited proto image with a matching sha256 MUST fail against the immutable freeze commit.
  const freezeAdditive = [{ file: 'runtime/v1/ai.proto', from: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n', to: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n  SCENARIO_TYPE_GATE_FIXTURE = 999;\n' }];
  withEditedProto(freezeAdditive, (protoDir, innerDir) => {
    const imagePath = path.join(innerDir, 'self-stamped-freeze.binpb');
    const bytes = buildWireImage({ buf: tool, protoDir, outputPath: imagePath });
    const stamped = { ...record, image: { ...record.image, sha256: sha256(bytes) } };
    assert.throws(
      () => verifyBaselineProvenance({ repoRoot, record: stamped, buf: tool, imagePath }),
      /is not the wire frozen at/u,
    );
  });
  withTempDir('nimi-proto-noncanonical-', (dir) => {
    const withSourceInfo = path.join(dir, 'with-source-info.binpb');
    const built = spawnSyncCommand(tool.command, ['build', '.', '--as-file-descriptor-set', '-o', withSourceInfo], {
      cwd: path.join(repoRoot, 'proto'),
      encoding: 'utf8',
    });
    assert.equal(built.status, 0, built.stderr || built.stdout);
    const bytes = fs.readFileSync(withSourceInfo);
    const stamped = { ...record, image: { ...record.image, sha256: sha256(bytes) } };
    assert.throws(
      () => verifyBaselineProvenance({ repoRoot, record: stamped, buf: tool, imagePath: withSourceInfo }),
      /is not the wire frozen at/u,
    );
  });

  // Published-tag provenance remains strict: a matching published tag passes, while a self-stamped image fails.
  withTempDir('nimi-proto-published-', (dir) => {
    const published = publishedRecordFixture();
    const publishedBytes = buildWireImageFromCommit({ repoRoot, buf: tool, commit: published.source.commit });
    const publishedPath = path.join(dir, 'published.binpb');
    fs.writeFileSync(publishedPath, publishedBytes);
    const validPublished = { ...published, image: { ...published.image, sha256: sha256(publishedBytes) } };
    verifyBaselineProvenance({ repoRoot, record: validPublished, buf: tool, imagePath: publishedPath });

    const additive = [{ file: 'runtime/v1/ai.proto', from: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n', to: '  SCENARIO_TYPE_TEXT_ANNOTATE = 14;\n  SCENARIO_TYPE_GATE_FIXTURE = 999;\n' }];
    withEditedProto(additive, (protoDir, innerDir) => {
      const imagePath = path.join(innerDir, 'self-stamped.binpb');
      const bytes = buildWireImage({ buf: tool, protoDir, outputPath: imagePath });
      const stamped = { ...published, image: { ...published.image, sha256: sha256(bytes) } };
      assert.throws(() => verifyBaselineProvenance({ repoRoot, record: stamped, buf: tool, imagePath }), /is not the wire published at/u);
    });
    assert.throws(
      () => verifyBaselineProvenance({ repoRoot, record: { ...validPublished, source: { ...validPublished.source, commit: '0'.repeat(40) } }, buf: tool, imagePath: publishedPath }),
      /not the recorded published commit/u,
    );
    assert.throws(
      () => verifyBaselineProvenance({ repoRoot, record: { ...validPublished, source: { ...validPublished.source, tag: 'sdk/v999.0.0' } }, buf: tool, imagePath: publishedPath }),
      /is not available locally; fetch it/u,
    );
  });
});
