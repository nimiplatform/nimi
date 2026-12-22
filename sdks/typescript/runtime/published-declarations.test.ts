import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const entries = Object.values(manifest.exports as Record<string, { types: string }>)
  .map(({ types }) => join(root, types));

for (const mode of ['Bundler', 'NodeNext'] as const) {
  test(`published SDK declarations resolve under ${mode} without the optional Node gRPC transport`, () => {
    const options: ts.CompilerOptions = {
      module: mode === 'NodeNext' ? ts.ModuleKind.NodeNext : ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind[mode],
      target: ts.ScriptTarget.ES2022,
      types: ['node'],
      noEmit: true,
      strict: true,
      skipLibCheck: false,
    };
    const host = ts.createCompilerHost(options);
    // The SDK workspace installs this peer to exercise its real Node transport.
    const exists = host.directoryExists!;
    host.directoryExists = dir => !dir.replaceAll('\\', '/').endsWith('/node_modules/@grpc/grpc-js') && exists(dir);
    const program = ts.createProgram(entries, options, host);
    const errors = ts.getPreEmitDiagnostics(program);
    assert.equal(errors.length, 0, ts.formatDiagnostics(errors, host));
  });
}
