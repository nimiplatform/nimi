#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSyncCommand } from './lib/command-runner.mjs';
import { publishBuildOutput, temporaryOutputPath } from './lib/build-output-publisher.mjs';

const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

function parseArgs(argv) {
  const options = {
    tsconfig: 'tsconfig.build.json',
    outDir: 'dist',
    tscCwd: '',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--tsconfig') {
      const value = String(argv[index + 1] || '').trim();
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value after --tsconfig');
      }
      options.tsconfig = value;
      index += 1;
      continue;
    }
    if (token === '--out-dir') {
      const value = String(argv[index + 1] || '').trim();
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value after --out-dir');
      }
      options.outDir = value;
      index += 1;
      continue;
    }
    if (token === '--tsc-cwd') {
      const value = String(argv[index + 1] || '').trim();
      if (!value || value.startsWith('--')) {
        throw new Error('Missing value after --tsc-cwd');
      }
      options.tscCwd = value;
      index += 1;
      continue;
    }
    if (token === '--help' || token === '-h') {
      process.stdout.write(
        [
          'Usage: node scripts/build-typescript-package.mjs [--tsconfig <path>] [--out-dir <path>] [--tsc-cwd <path>]',
          '',
          'Defaults:',
          '  --tsconfig tsconfig.build.json',
          '  --out-dir dist',
          '  --tsc-cwd <package root>',
          '',
        ].join('\n'),
      );
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${token}`);
  }

  return options;
}

function walkFiles(rootDir, output) {
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(absolutePath, output);
      continue;
    }
    if (entry.isFile()) {
      output.push(absolutePath);
    }
  }
}

function shouldRewriteSpecifier(specifier) {
  // tsc can emit import("..") and extensionless names ending in ".generated".
  return /^\.{1,2}(?:\/|$)/u.test(specifier) && !/\.(?:[cm]?js|json)$/u.test(specifier);
}

function appendPathSuffix(specifier, suffix) {
  if (suffix.startsWith('/')) {
    return `${specifier}${suffix}`;
  }
  if (specifier.endsWith('/')) {
    return `${specifier}${suffix}`;
  }
  return `${specifier}${suffix}`;
}

function resolveRuntimeSpecifier(filePath, specifier) {
  if (!shouldRewriteSpecifier(specifier)) {
    return specifier;
  }

  const importerDir = path.dirname(filePath);
  const absoluteBase = path.resolve(importerDir, specifier);
  const fileCandidates = ['.js', '.mjs', '.cjs'];
  for (const extension of fileCandidates) {
    if (fs.existsSync(`${absoluteBase}${extension}`)) {
      return appendPathSuffix(specifier, extension);
    }
  }

  const indexCandidates = ['/index.js', '/index.mjs', '/index.cjs'];
  for (const suffix of indexCandidates) {
    if (fs.existsSync(`${absoluteBase}${suffix}`)) {
      return appendPathSuffix(specifier, suffix);
    }
  }

  return specifier;
}

function rewriteImportSpecifiers(filePath, content) {
  const patterns = [
    /(\bfrom\s*['"])([^'"]+)(['"])/g,
    /(\bimport\s*['"])([^'"]+)(['"])/g,
    /(\bimport\(\s*['"])([^'"]+)(['"]\s*\))/g,
  ];

  let output = content;
  for (const pattern of patterns) {
    output = output.replace(pattern, (full, prefix, specifier, suffix) => {
      const resolved = resolveRuntimeSpecifier(filePath, specifier);
      if (resolved === specifier) {
        return full;
      }
      return `${prefix}${resolved}${suffix}`;
    });
  }

  return output;
}

function rewriteDistImports(outDirAbsolute) {
  if (!fs.existsSync(outDirAbsolute)) {
    throw new Error(`build output directory does not exist: ${outDirAbsolute}`);
  }

  const files = [];
  walkFiles(outDirAbsolute, files);
  const targetExtensions = new Set(['.js', '.mjs', '.cjs', '.d.ts', '.d.mts', '.d.cts']);
  let rewritten = 0;

  for (const filePath of files) {
    const normalized = filePath.replace(/\\/g, '/');
    const extension = normalized.endsWith('.d.ts')
      ? '.d.ts'
      : normalized.endsWith('.d.mts')
        ? '.d.mts'
        : normalized.endsWith('.d.cts')
          ? '.d.cts'
          : path.extname(filePath);
    if (!targetExtensions.has(extension)) {
      continue;
    }

    const source = fs.readFileSync(filePath, 'utf8');
    let output = rewriteImportSpecifiers(filePath, source);
    if (path.relative(outDirAbsolute, filePath) === path.join('runtime', 'node-grpc.d.ts')) {
      // Public SDK declarations reference this private module for transport
      // options. Its internal error re-export pulls the optional gRPC adapter
      // into every consumer's type graph, even when no transport is loaded.
      output = output.replace(/^export \{ RuntimeNodeGrpcTransportError \} from ['"]\.\/node-grpc-errors\.js['"];$/mu, '');
    }
    if (output === source) {
      continue;
    }
    fs.writeFileSync(filePath, output);
    rewritten += 1;
  }

  return rewritten;
}

function runTsc(cwd, tsconfigPath, outDir) {
  const result = spawnSyncCommand(PNPM_BIN, ['exec', 'tsc', '-p', tsconfigPath, '--outDir', outDir], {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`tsc failed for ${tsconfigPath}`);
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const packageRoot = process.cwd();
  const tsconfigAbsolute = path.resolve(packageRoot, options.tsconfig);
  const outDirAbsolute = path.resolve(packageRoot, options.outDir);

  if (!fs.existsSync(tsconfigAbsolute)) {
    throw new Error(`tsconfig not found: ${tsconfigAbsolute}`);
  }

  const stagingDir = temporaryOutputPath(outDirAbsolute, 'staging');
  let rewritten;
  try {
    runTsc(
      options.tscCwd ? path.resolve(packageRoot, options.tscCwd) : packageRoot,
      tsconfigAbsolute,
      stagingDir,
    );
    rewritten = rewriteDistImports(stagingDir);
    publishBuildOutput(stagingDir, outDirAbsolute);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  process.stdout.write(
    `[build-typescript-package] built ${path.relative(packageRoot, outDirAbsolute)} (rewrote ${rewritten} file(s))\n`,
  );
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[build-typescript-package] failed: ${message}\n`);
  process.exit(1);
}
