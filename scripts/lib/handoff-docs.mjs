import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  authorityLinkIndex,
  checkEngineeringDocsBasis,
  listSnippetRegions,
  readEngineeringDocsBasis,
  selectDocsTopicsReview,
} from './docs-source.mjs';

export const digest = (data) => createHash('sha256').update(data).digest('hex');

export function write(root, file, value) {
  const dest = path.join(root, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(
    dest,
    typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2) + '\n',
  );
}

export const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();

export const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function run(cwd, command, ...args) {
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 240000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (e) {
    throw new Error(`${command} ${args.join(' ')}: ${e.stdout?.slice(-1200)} ${e.stderr?.slice(-650)}`);
  }
}

const MOTHER_TEXT_FILES = [
  'PHILOSOPHY.md',
  'PHILOSOPHY.zh-CN.md',
  'VISION.md',
  'VISION.zh-CN.md',
  'README.md',
  'README.zh-CN.md',
];

function gitHeadSha256(file) {
  try {
    const raw = execFileSync('git', ['show', `HEAD:${file}`], {
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { trackedInHead: true, headSha256: digest(raw) };
  } catch {
    return { trackedInHead: false, headSha256: null };
  }
}

export function extractMarkdownStructure(text) {
  const headings = [];
  const anchors = [];
  for (const line of text.replace(/\r\n/gu, '\n').split('\n')) {
    const match = /^(#{1,6})\s+(.+?)(?:\s+\{#([a-z0-9-]+)\})?\s*$/u.exec(line);
    if (!match) continue;
    const anchor = match[3] || null;
    headings.push({ level: match[1].length, title: match[2].trim(), anchor });
    if (anchor) anchors.push(anchor);
  }
  return { headings, anchors };
}

export function collectManuscripts(stage, revision, generatedAt) {
  const files = {};
  let anyModified = false;
  for (const file of MOTHER_TEXT_FILES) {
    assert(fs.existsSync(file), `Missing canonical mother text: ${file}`);
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8');
    const sha256 = digest(bytes);
    const { trackedInHead, headSha256 } = gitHeadSha256(file);
    const workingTreeModified = !trackedInHead || headSha256 !== sha256;
    if (workingTreeModified) anyModified = true;
    const { headings, anchors } = extractMarkdownStructure(text);
    write(stage, `manuscripts/${file}`, bytes);
    files[file] = {
      path: `manuscripts/${file}`,
      repoPath: file,
      sha256,
      bytes: bytes.length,
      trackedInHead,
      workingTreeModified,
      headingCount: headings.length,
      anchors,
    };
  }
  assert.deepEqual(
    files['PHILOSOPHY.md'].anchors,
    files['PHILOSOPHY.zh-CN.md'].anchors,
    'PHILOSOPHY.md and PHILOSOPHY.zh-CN.md explicit {#anchor} sets must match',
  );
  assert(
    files['PHILOSOPHY.md'].anchors.includes('p8') && files['PHILOSOPHY.md'].anchors.length >= 26,
    'PHILOSOPHY.md missing expected revised anchors (#p8)',
  );
  if (fs.existsSync('LICENSE')) {
    write(stage, 'manuscripts/LICENSE', fs.readFileSync('LICENSE'));
  }
  const domainDigest = digest(
    JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.sha256]))),
  );
  const manifest = {
    schema: 2,
    domain: 'manuscripts',
    domainDigest,
    sourceRevision: revision,
    workingTreeModified: anyModified,
    generatedAt,
    owner: 'nimi',
    authorityNote: 'Root PHILOSOPHY*.md and VISION*.md are the sole canonical mother texts. Creative consumes them verbatim without maintaining divergent philosophical stances.',
    files,
  };
  write(stage, 'manuscripts/manifest.json', manifest);
  return manifest;
}

export function collectDeveloperExamples(stage) {
  const patterns = [
    'examples/sdk',
    'examples/integrations',
    'examples/apps/hello-nimi-app',
    'examples/apps/pc-app-tunnel',
    'examples/remote-runtime-web/README.md',
    'examples/remote-runtime-mobile/README.md',
  ];
  const entries = {};
  for (const file of git('ls-files', '--', ...patterns).split('\n').filter(Boolean).sort()) {
    if (path.basename(file) === 'AGENTS.md') continue;
    assert(
      fs.lstatSync(file).isFile() && !/(?:^|\/)(?:\.env|\.local|node_modules|dist\/)/u.test(file),
      file,
    );
    const bytes = fs.readFileSync(file);
    write(stage, `developer/${file}`, bytes);
    const regions = /\.(?:ts|tsx|js|mjs|cjs|py|go|rs|sh|md)$/u.test(file)
      ? listSnippetRegions(file)
      : [];
    entries[file] = {
      handoffPath: `developer/${file}`,
      sha256: digest(bytes),
      bytes: bytes.length,
      ...(regions.length ? { regions } : {}),
    };
  }
  const manifest = {
    schema: 2,
    count: Object.keys(entries).length,
    regionFileCount: Object.values(entries).filter((e) => e.regions?.length).length,
    files: entries,
  };
  write(stage, 'developer/examples-manifest.json', manifest);
  return manifest;
}

export function collectEngineeringDocsBasis(stage, revision, previousRevision = null) {
  const report = checkEngineeringDocsBasis('.');
  assert(report, 'Missing config/docs-engineering-basis.json');
  assert.deepEqual(report.errors, [], `Engineering docs basis errors:\n${report.errors.join('\n')}`);

  const authorityMap = authorityLinkIndex('.');
  const basis = readEngineeringDocsBasis('.', authorityMap);
  const activeAuthority = {};
  const specFilesSet = new Set();
  for (const [id, info] of [...authorityMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (info.removed) continue;
    activeAuthority[id] = info.file;
    specFilesSet.add(info.file);
  }

  const trackedTargets = new Set([...specFilesSet, ...basis.motherTexts]);
  for (const topic of basis.topics) {
    for (const src of topic.sources) trackedTargets.add(src);
    for (const ex of topic.examples) trackedTargets.add(ex.file);
  }

  const sourceObjects = {};
  for (const target of [...trackedTargets].sort()) {
    if (!fs.existsSync(target)) continue;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      sourceObjects[target] = {
        kind: 'file',
        sha256: digest(fs.readFileSync(target)),
      };
    } else if (stat.isDirectory()) {
      const children = git('ls-files', '--', target).split('\n').filter(Boolean).sort();
      const treeHash = createHash('sha256');
      for (const child of children) {
        if (fs.existsSync(child) && fs.statSync(child).isFile()) {
          treeHash.update(`${child}:${digest(fs.readFileSync(child))}\n`);
        }
      }
      sourceObjects[target] = {
        kind: 'directory',
        trackedFiles: children.length,
        sha256: treeHash.digest('hex'),
      };
    }
  }

  let changedFilesSincePrevious = [];
  let compared = false;
  if (previousRevision && /^[a-f0-9]{40}$/u.test(previousRevision)) {
    try {
      const committedDiff = git('diff', '--name-only', previousRevision, revision)
        .split('\n')
        .filter(Boolean);
      changedFilesSincePrevious = [...new Set(committedDiff)].sort();
      compared = true;
    } catch {
      // A shallow clone may lack the base commit. Never report a clean diff.
      console.warn('Developer base revision unavailable, review all documentation topics');
    }
  }
  const impactedTopics = compared
    ? selectDocsTopicsReview('.', changedFilesSincePrevious)
    : basis.topics.map((t) => t.topic).sort();

  const payload = {
    schema: 2,
    revision,
    previousRevision,
    compared,
    ownership: {
      mainRepoOutputs: [
        'Active .nimi/spec/** authority unit IDs and owning files',
        'Topic-level authority, admitted source path, and runnable example #region bindings (config/docs-engineering-basis.json)',
        'SHA-256 fingerprints of referenced source files, directories, and mother texts',
        'Impacted documentation topic candidates between revisions (conservative file/directory change detection)',
      ],
      creativeMaintains: [
        'Official docs.nimi.ai prose, information architecture, navigation, sidebars, search index, and URLs',
        'Mapping from engineering topics to concrete English and Chinese Docs pages (source-basis.json)',
        'Reader tutorials, user task guides (guide/*), and interactive documentation components',
      ],
      humanReviewRequired: [
        'Judging whether an impacted topic change alters reader-facing commands, prerequisites, or architectural explanations',
        'Authoring natural English and Chinese tutorial updates without mechanical regex text substitution',
      ],
    },
    summary: {
      topics: basis.topics.length,
      mappedTopics: basis.topics.filter((t) => t.mapped).length,
      legacyMappedPageEquivalents: basis.topics.filter((t) => t.mapped).reduce((n, t) => n + t.legacyDocsPaths.length, 0),
      activeAuthorityUnits: Object.keys(activeAuthority).length,
      trackedSourceTargets: Object.keys(sourceObjects).length,
      impactedTopicCount: impactedTopics.length,
    },
    impactedTopics,
    changedFilesSincePrevious,
    topics: basis.topics.map((t) => ({
      topic: t.topic,
      mapped: t.mapped,
      authority: t.ids,
      authorityFiles: [...new Set(t.authorityFiles)].sort(),
      sources: t.sources,
      ...(t.examples.length ? { examples: t.examples } : {}),
      ...(t.legacyDocsPaths.length ? { legacyDocsPaths: t.legacyDocsPaths } : {}),
    })),
    authority: activeAuthority,
    objects: sourceObjects,
  };

  write(stage, 'developer/docs-basis.json', payload);
  write(stage, 'facts/docs-basis.json', payload);
  return payload;
}
