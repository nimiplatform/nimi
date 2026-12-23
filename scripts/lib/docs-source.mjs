import fs from 'node:fs';
import path from 'node:path';

const marker = /^<!-- nimi-docs: (.+) -->$/gmu;
const ownSource = /^https:\/\/github\.com\/nimiplatform\/nimi\/blob\/main\/([^?#]+)(?:[?#].*)?$/u;
const displayMathRegexp = /(?<!\\|\$)\$\$(?!\$)((?:(?!\n[ \t]*\n)[\s\S])+?)(?<!\\)\$\$(?!\$)/gu;
const inlineMathRegexp = /(?<![A-Za-z0-9_\\$])\$(?!\$)(?=\S)([^$\n]*\S)(?<!\\)\$(?![A-Za-z0-9_{$\\])/gu;
const regionRegexps = [
  /^\/\/ ?#?((?:end)?region) ([\w*-]+)$/u,
  /^\/\* ?#((?:end)?region) ([\w*-]+) ?\*\/$/u,
  /^#pragma ((?:end)?region) ([\w*-]+)$/u,
  /^<!-- #?((?:end)?region) ([\w*-]+) -->$/u,
  /^#((?:End )Region) ([\w*-]+)$/u,
  /^::#((?:end)region) ([\w*-]+)$/u,
  /^# ?((?:end)?region) ([\w*-]+)$/u,
];

function hasHomeLayout(text) {
  const match = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  return Boolean(match && /^layout:[ \t]*(?:home|'home'|"home")[ \t]*(?:#.*)?$/mu.test(match[1]));
}

function stripMarkdownCode(text) {
  const lines = text.replace(/\r\n/gu, '\n').split('\n');
  let fenceChar = null;
  let fenceLen = 0;
  const unfenced = lines.map(line => {
    const trimmed = line.replace(/^(?:[ \t]*>[ \t]?)*[ \t]*/u, '');
    if (fenceChar === null) {
      const open = /^(`{3,}|~{3,})(.*)$/u.exec(trimmed);
      if (open && (open[1][0] !== '`' || !open[2].includes('`'))) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        return '';
      }
      return line;
    }
    if (new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`, 'u').test(trimmed)) {
      fenceChar = null;
      fenceLen = 0;
    }
    return '';
  }).join('\n');

  let out = '';
  for (let i = 0; i < unfenced.length;) {
    if (unfenced[i] === '`') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && unfenced[j] === '\\'; j -= 1) backslashes += 1;
      let run = 0;
      while (unfenced[i + run] === '`') run += 1;
      if (backslashes % 2 === 0) {
        const paraBreak = unfenced.slice(i + run).search(/\n[ \t]*\n/u);
        const limit = paraBreak === -1 ? unfenced.length : i + run + paraBreak;
        let close = -1;
        for (let k = i + run; k < limit;) {
          if (unfenced[k] === '`') {
            let closeRun = 0;
            while (k + closeRun < limit && unfenced[k + closeRun] === '`') closeRun += 1;
            if (closeRun === run) {
              close = k + closeRun;
              break;
            }
            k += closeRun;
          } else {
            k += 1;
          }
        }
        if (close !== -1) {
          out += unfenced.slice(i, close).replace(/[^\n]/gu, ' ');
          i = close;
          continue;
        }
      }
      out += unfenced.slice(i, i + run);
      i += run;
    } else {
      out += unfenced[i];
      i += 1;
    }
  }
  return out;
}

function isLikelyLatexMath(inner) {
  if (/\\(?:[A-Za-z]+|[{}])/u.test(inner)) return true;
  if (/[A-Za-z0-9)\]}](?:\^(?:[A-Za-z0-9+-]|\{[^}]+\})|_(?:\{[^}]+\}|[0-9]|[A-Za-z](?![A-Za-z])))/u.test(inner)) return true;
  if (/^[A-Za-z]$/u.test(inner)) return true;
  if (/^[A-Za-z]\([A-Za-z0-9, +\-*/^_{}\\()]+\)$/u.test(inner)) return true;
  if (
    /^[A-Za-z0-9_.,()[\] ]+(?:[=<>≤≥≠±≈×÷+*/-][A-Za-z0-9_.,()[\] ]+)+$/u.test(inner)
    && !/[A-Za-z]{2,}\s+[A-Za-z]{2,}/u.test(inner)
  ) return true;
  return false;
}

function findUnrenderedLatexMath(prose) {
  const findings = [];
  const withoutDisplay = prose.replace(displayMathRegexp, (full, inner, offset) => {
    if (/\S/u.test(inner)) {
      findings.push({ index: offset, snippet: full.replace(/\s+/gu, ' ').slice(0, 60) });
    }
    return full.replace(/[^\n]/gu, ' ');
  });
  inlineMathRegexp.lastIndex = 0;
  let match;
  while ((match = inlineMathRegexp.exec(withoutDisplay)) !== null) {
    if (isLikelyLatexMath(match[1])) {
      findings.push({ index: match.index, snippet: match[0].slice(0, 60) });
    } else {
      inlineMathRegexp.lastIndex = match.index + 1;
    }
  }
  findings.sort((a, b) => a.index - b.index);
  return findings.map(finding => ({
    line: prose.slice(0, finding.index).split('\n').length,
    snippet: finding.snippet,
  }));
}

function matchRegionTag(line, regexp, regionName, end = false) {
  const [full, tag, name] = regexp.exec(line.trim()) || [];
  return Boolean(full && tag && name === regionName && (end ? /^[Ee]nd ?[rR]egion$/u : /^[rR]egion$/u).test(tag));
}

export function hasSnippetRegion(filePath, regionName) {
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/gu, '\n').split('\n');
  let activeRegexp = null;
  for (const line of lines) {
    if (activeRegexp === null) {
      for (const regexp of regionRegexps) {
        if (matchRegionTag(line, regexp, regionName, false)) {
          activeRegexp = regexp;
          break;
        }
      }
    } else if (matchRegionTag(line, activeRegexp, regionName, true)) {
      return true;
    }
  }
  return false;
}

export function listSnippetRegions(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/gu, '\n').split('\n');
  const closed = [];
  let active = null;
  for (const line of lines) {
    if (active === null) {
      for (const regexp of regionRegexps) {
        const [full, tag, name] = regexp.exec(line.trim()) || [];
        if (full && tag && name && /^[rR]egion$/u.test(tag)) {
          active = { regexp, name };
          break;
        }
      }
    } else if (matchRegionTag(line, active.regexp, active.name, true)) {
      closed.push(active.name);
      active = null;
    }
  }
  return [...new Set(closed)].sort();
}

function filesUnder(root, accept) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    if (['node_modules', '.vitepress', 'superpowers'].includes(entry.name)) return [];
    const file = path.join(root, entry.name);
    return entry.isDirectory() ? filesUnder(file, accept) : entry.isFile() && accept(file) ? [file] : [];
  });
}

function inside(root, value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || path.isAbsolute(value)) throw new Error(`invalid repository path: ${value}`);
  const resolved = path.resolve(root, value);
  if (!resolved.startsWith(path.resolve(root) + path.sep)) throw new Error(`path leaves repository: ${value}`);
  return resolved;
}

function stringList(value, field) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) throw new Error(`${field} must be a string array`);
  return [...new Set(value)];
}

// This is a link index over formatter-owned IDs, not a replacement AuthorityIR
// or semantic validator. nimicoding authority check retains canonical validation.
export function authorityLinkIndex(repoRoot) {
  const index = new Map();
  for (const file of filesUnder(path.join(repoRoot, '.nimi/spec'), name => /\.authority\.(yaml|md)$/u.test(name))) {
    const text = fs.readFileSync(file, 'utf8');
    const markdown = file.endsWith('.md');
    const ids = [...text.matchAll(markdown ? /^id: ([a-z0-9.-]+)$/gmu : /^  - id: ([a-z0-9.-]+)$/gmu)];
    for (const [position, match] of ids.entries()) {
      if (index.has(match[1])) throw new Error(`duplicate authority link target: ${match[1]}`);
      const block = text.slice(match.index, ids[position + 1]?.index ?? text.length);
      index.set(match[1], { file: path.relative(repoRoot, file).replaceAll('\\', '/'), removed: /^\s*lifecycle: removed\s*$/mu.test(block) });
    }
  }
  return index;
}

export function readDocsSources(repoRoot, authority = authorityLinkIndex(repoRoot)) {
  const pages = filesUnder(path.join(repoRoot, 'docs'), file => file.endsWith('.md') && path.basename(file) !== 'AGENTS.md');
  return pages.map(file => {
    const relative = path.relative(repoRoot, file).replaceAll('\\', '/');
    const text = fs.readFileSync(file, 'utf8');
    const matches = [...text.matchAll(marker)];
    if (matches.length > 1) throw new Error(`${relative}: duplicate nimi-docs metadata`);
    const metadata = matches.length ? JSON.parse(matches[0][1]) : null;
    if (metadata !== null && (!metadata || Array.isArray(metadata) || typeof metadata !== 'object'
      || Object.keys(metadata).some(key => !['authority', 'sources'].includes(key)))) throw new Error(`${relative}: invalid nimi-docs metadata`);
    const ids = metadata ? stringList(metadata.authority, `${relative}: authority`) : [];
    const sources = metadata ? stringList(metadata.sources, `${relative}: sources`) : [];
    const authorityFiles = ids.map(id => {
      const target = authority.get(id);
      if (!target || target.removed) throw new Error(`${relative}: ${target ? 'removed' : 'missing'} authority ${id}`);
      return target.file;
    });
    sources.forEach(source => inside(repoRoot, source));
    return { file: relative, text, ids, sources, authorityFiles, mapped: metadata !== null };
  });
}

export const ENGINEERING_DOCS_BASIS_FILE = 'config/docs-engineering-basis.json';

export function readEngineeringDocsBasis(repoRoot, authority = authorityLinkIndex(repoRoot)) {
  const basisFile = path.join(repoRoot, ENGINEERING_DOCS_BASIS_FILE);
  if (!fs.existsSync(basisFile)) return null;
  const raw = JSON.parse(fs.readFileSync(basisFile, 'utf8'));
  if (!raw || typeof raw !== 'object' || raw.schemaVersion !== 1 || !Array.isArray(raw.topics)) {
    throw new Error(`${ENGINEERING_DOCS_BASIS_FILE}: invalid engineering docs basis manifest`);
  }
  const motherTexts = raw.motherTexts ? stringList(raw.motherTexts, `${ENGINEERING_DOCS_BASIS_FILE}: motherTexts`) : [];
  motherTexts.forEach(file => inside(repoRoot, file));
  const seenTopics = new Set();
  const topics = raw.topics.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || typeof entry.topic !== 'string' || !entry.topic.trim()) {
      throw new Error(`${ENGINEERING_DOCS_BASIS_FILE}: invalid topic at index ${idx}`);
    }
    const topic = entry.topic.trim();
    if (seenTopics.has(topic)) throw new Error(`${ENGINEERING_DOCS_BASIS_FILE}: duplicate topic ${topic}`);
    seenTopics.add(topic);
    const ids = entry.authority?.length ? stringList(entry.authority, `${topic}: authority`) : [];
    const sources = entry.sources?.length ? stringList(entry.sources, `${topic}: sources`) : [];
    const authorityFiles = ids.map(id => {
      const target = authority.get(id);
      if (!target || target.removed) throw new Error(`${ENGINEERING_DOCS_BASIS_FILE} (${topic}): ${target ? 'removed' : 'missing'} authority ${id}`);
      return target.file;
    });
    sources.forEach(source => inside(repoRoot, source));
    const examples = Array.isArray(entry.examples) ? entry.examples.map(ex => {
      if (!ex || typeof ex.file !== 'string' || !ex.file.trim()) {
        throw new Error(`${ENGINEERING_DOCS_BASIS_FILE} (${topic}): invalid example entry`);
      }
      inside(repoRoot, ex.file);
      const regions = ex.regions?.length ? stringList(ex.regions, `${topic} (${ex.file}): regions`) : [];
      return { file: ex.file, regions };
    }) : [];
    const legacyDocsPaths = entry.legacyDocsPaths?.length
      ? stringList(entry.legacyDocsPaths, `${topic}: legacyDocsPaths`)
      : [];
    return {
      topic,
      mapped: Boolean(entry.mapped || ids.length > 0),
      ids,
      authorityFiles,
      sources,
      examples,
      legacyDocsPaths,
    };
  });
  return { file: ENGINEERING_DOCS_BASIS_FILE, motherTexts, topics };
}

export function checkEngineeringDocsBasis(repoRoot, snapshot) {
  const basis = readEngineeringDocsBasis(repoRoot, snapshot?.authority);
  if (!basis) return null;
  const errors = [];
  const checkPath = (label, target) => {
    try {
      const resolved = inside(repoRoot, target);
      if (snapshot ? !snapshot.sources.has(target) && !fs.existsSync(resolved) : !fs.existsSync(resolved)) {
        errors.push(`${label}: missing source ${target}`);
        return null;
      }
      return resolved;
    } catch (error) {
      errors.push(`${label}: ${error.message}`);
      return null;
    }
  };
  for (const doc of basis.motherTexts) {
    const resolved = checkPath(ENGINEERING_DOCS_BASIS_FILE, doc);
    if (resolved && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const prose = stripMarkdownCode(fs.readFileSync(resolved, 'utf8'));
      for (const finding of findUnrenderedLatexMath(prose)) {
        errors.push(`${doc}:${finding.line}: unrendered LaTeX math ${finding.snippet}`);
      }
    }
  }
  for (const topic of basis.topics) {
    const label = `${ENGINEERING_DOCS_BASIS_FILE}#${topic.topic}`;
    for (const source of topic.sources) checkPath(label, source);
    for (const ex of topic.examples) {
      const resolved = checkPath(label, ex.file);
      if (!resolved || !fs.existsSync(resolved)) continue;
      if (!fs.statSync(resolved).isFile()) {
        errors.push(`${label}: example source is not a file ${ex.file}`);
        continue;
      }
      for (const region of ex.regions) {
        if (!hasSnippetRegion(resolved, region)) {
          errors.push(`${label}: missing snippet region #${region} in ${ex.file}`);
        }
      }
    }
  }
  return {
    topics: basis.topics.length,
    mappedTopics: basis.topics.filter(t => t.mapped).length,
    motherTexts: basis.motherTexts.length,
    errors,
  };
}

export function selectDocsTopicsReview(repoRoot, changedFiles) {
  const basis = readEngineeringDocsBasis(repoRoot);
  if (!basis) return [];
  const changed = changedFiles.map(file => file.replaceAll('\\', '/'));
  return basis.topics
    .filter(topic =>
      changed.some(file =>
        topic.legacyDocsPaths.includes(file)
        || topic.authorityFiles.includes(file)
        || topic.sources.some(source => file === source || file.startsWith(source.replace(/\/$/u, '') + '/'))
        || topic.examples.some(ex => file === ex.file),
      ))
    .map(topic => topic.topic)
    .sort();
}

// An exported site carries a bounded, reviewed reference index. Includes still
// require real files. The repository gate always resolves from original inputs.
export function checkDocsSources(repoRoot, snapshot) {
  const hasDocsDir = fs.existsSync(path.join(repoRoot, 'docs'));
  const engineeringReport = !snapshot ? checkEngineeringDocsBasis(repoRoot) : null;
  if (!hasDocsDir && engineeringReport) {
    return {
      pages: engineeringReport.topics,
      mappedPages: engineeringReport.mappedTopics,
      topics: engineeringReport.topics,
      mappedTopics: engineeringReport.mappedTopics,
      errors: engineeringReport.errors,
    };
  }
  const records = readDocsSources(repoRoot, snapshot?.authority);
  const errors = [...(engineeringReport?.errors ?? [])];
  const exists = (record, target, line, snippet = false) => {
    try {
      const resolved = inside(repoRoot, target);
      const local = snippet || /^(?:examples|docs)\//u.test(target);
      if (snapshot && !local ? !snapshot.sources.has(target) : !fs.existsSync(resolved)) {
        errors.push(`${record.file}:${line}: missing source ${target}`);
        return null;
      }
      return resolved;
    } catch (error) {
      errors.push(`${record.file}:${line}: ${error.message}`);
      return null;
    }
  };
  for (const record of records) {
    const basis = /^## Source Basis\s*$/mu.exec(record.text);
    if (basis) {
      const tail = record.text.slice(basis.index);
      for (const link of tail.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
        const match = ownSource.exec(link[1]);
        if (!match) continue; // Other repositories and release URLs have external owners.
        const line = record.text.slice(0, basis.index + link.index).split('\n').length;
        exists(record, decodeURIComponent(match[1]), line);
      }
    } else if (!hasHomeLayout(record.text)) {
      errors.push(`${record.file}: missing Source Basis`);
    }
    for (const source of record.sources) exists(record, source, 1);
    const prose = stripMarkdownCode(record.text);
    for (const include of prose.matchAll(/^ {0,3}<<<[ \t]*([^\s#{]+)(?:#([^\s{\[]+))?.*$/gmu)) {
      const source = include[1].startsWith('@/')
        ? path.resolve(repoRoot, 'docs', include[1].slice(2))
        : path.resolve(repoRoot, path.dirname(record.file), include[1]);
      const target = path.relative(repoRoot, source).replaceAll('\\', '/');
      const line = prose.slice(0, include.index).split('\n').length;
      const resolved = exists(record, target, line, true);
      if (!resolved) continue;
      if (!fs.statSync(resolved).isFile()) {
        errors.push(`${record.file}:${line}: snippet source is not a file ${target}`);
      } else if (include[2] && !hasSnippetRegion(resolved, include[2])) {
        errors.push(`${record.file}:${line}: missing snippet region #${include[2]} in ${target}`);
      }
    }
    for (const finding of findUnrenderedLatexMath(prose)) {
      errors.push(`${record.file}:${finding.line}: unrendered LaTeX math ${finding.snippet}`);
    }
    if (record.mapped && !record.file.startsWith('docs/zh/')) {
      const counterpart = records.find(row => row.file === record.file.replace('docs/', 'docs/zh/'));
      const bindings = row => JSON.stringify({ ids: [...row.ids].sort(), sources: [...row.sources].sort() });
      if (!counterpart?.mapped || bindings(record) !== bindings(counterpart)) errors.push(`${record.file}: Chinese counterpart must reference the same authority and sources`);
    }
  }
  return {
    pages: records.length,
    mappedPages: records.filter(row => row.mapped).length,
    ...(engineeringReport ? { topics: engineeringReport.topics, mappedTopics: engineeringReport.mappedTopics } : {}),
    errors,
  };
}

// File-level selection is deliberately conservative: candidates need semantic
// review; a matching reference or a passing build is not conformance evidence.
export function selectDocsReview(repoRoot, changedFiles) {
  if (!fs.existsSync(path.join(repoRoot, 'docs'))) {
    return selectDocsTopicsReview(repoRoot, changedFiles);
  }
  const records = readDocsSources(repoRoot);
  const changed = changedFiles.map(file => file.replaceAll('\\', '/'));
  const selected = records.filter(record => changed.includes(record.file) || record.mapped && changed.some(file =>
    record.authorityFiles.includes(file) || record.sources.some(source => file === source || file.startsWith(source.replace(/\/$/u, '') + '/'))));
  const result = new Set(selected.map(row => row.file));
  for (const file of [...result]) {
    const peer = file.startsWith('docs/zh/') ? file.replace('docs/zh/', 'docs/') : file.replace('docs/', 'docs/zh/');
    if (records.some(row => row.file === peer)) result.add(peer);
  }
  return [...result].sort();
}
