#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const sdkDistRoot = path.join(repoRoot, 'sdks', 'typescript', 'dist');

function parseArgs(argv) {
  let mode = 'local-mock';
  let binaryPath = '';
  let jsonOutput = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length).trim();
      continue;
    }
    if (arg === '--mode') {
      if (i + 1 >= argv.length) throw new Error('--mode requires a value (local-mock)');
      mode = String(argv[++i]).trim();
      continue;
    }
    if (arg.startsWith('--binary=')) {
      binaryPath = arg.slice('--binary='.length).trim();
      continue;
    }
    if (arg === '--binary') {
      if (i + 1 >= argv.length) throw new Error('--binary requires a path');
      binaryPath = String(argv[++i]).trim();
      continue;
    }
    throw new Error(`Unsupported argument: ${arg}`);
  }

  if (mode !== 'local-mock') {
    throw new Error(
      `Unsupported --mode "${mode}". scripts/accept-runtime-north-star.mjs exclusively runs the frozen-binary local-mock falsification (--mode=local-mock). For live real-provider checks, run: go -C runtime test -tags=liveprobe ./internal/services/ai`,
    );
  }
  return { mode, binaryPath, jsonOutput, help };
}

function printUsage() {
  process.stdout.write(
    [
      'Usage: node scripts/accept-runtime-north-star.mjs [options]',
      '',
      'Options:',
      '  --mode=local-mock                 Frozen-binary local-mock falsification (default: local-mock)',
      '  --binary <path>                   Pre-built frozen Runtime acceptance binary',
      '  --json                            Emit machine-readable JSON summary',
      '  --help                            Show this usage text',
      '',
      'Note: Live real-provider checks live in `go -C runtime test -tags=liveprobe ./internal/services/ai`.',
      'Statuses: PASS | FAIL',
    ].join('\n') + '\n',
  );
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

// Pure-Node minimal valid PNG encoder producing distinct pixel bytes per seed/alpha.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeTestPNG(width, height, seed, alpha = 255) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const px = row + 1 + x * 4;
      raw[px] = (seed + x * 17) & 0xff;
      raw[px + 1] = (seed * 3 + y * 29) & 0xff;
      raw[px + 2] = (seed ^ ((x + y) * 11)) & 0xff;
      raw[px + 3] = alpha & 0xff;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function isValidPNG(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.isBuffer(buf) && buf.length > 32 && buf.subarray(0, 8).equals(sig);
}

function makeMinimalWAV() {
  // Valid 16-bit mono 16kHz PCM WAV header with 160 samples (10ms) of silence.
  const dataLen = 320;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataLen, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataLen, 40);
  return buf;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function parseMultipart(contentType, bodyBuf) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  if (!match) {
    throw new Error(`Missing multipart boundary in Content-Type: ${contentType}`);
  }
  const boundary = match[1] || match[2];
  const delim = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');
  const parts = [];

  let pos = bodyBuf.indexOf(delim);
  while (pos !== -1) {
    pos += delim.length;
    if (bodyBuf.subarray(pos, pos + 2).equals(Buffer.from('--'))) {
      break;
    }
    if (bodyBuf.subarray(pos, pos + 2).equals(Buffer.from('\r\n'))) {
      pos += 2;
    }
    const nextPos = bodyBuf.indexOf(delim, pos);
    if (nextPos === -1) break;
    let partBuf = bodyBuf.subarray(pos, nextPos);
    if (partBuf.length >= 2 && partBuf[partBuf.length - 2] === 0x0d && partBuf[partBuf.length - 1] === 0x0a) {
      partBuf = partBuf.subarray(0, partBuf.length - 2);
    }
    const sepIdx = partBuf.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerText = partBuf.subarray(0, sepIdx).toString('utf8');
      const data = Buffer.from(partBuf.subarray(sepIdx + headerSep.length));
      const disp = /content-disposition:\s*([^\r\n]+)/i.exec(headerText)?.[1] || '';
      const name = /\bname="([^"]+)"/i.exec(disp)?.[1] || '';
      const filename = /\bfilename="([^"]+)"/i.exec(disp)?.[1] || '';
      const partContentType = /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1]?.trim() || '';
      parts.push({ name, filename, contentType: partContentType, data });
    }
    pos = nextPos;
  }
  return parts;
}

async function startHTTPServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    port: addr.port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function ensureSDKBuilt() {
  const indexPath = path.join(sdkDistRoot, 'index.js');
  if (fs.existsSync(indexPath)) {
    return;
  }
  const built = spawnSync('pnpm', ['--filter', '@nimiplatform/sdk', 'build'], {
    cwd: repoRoot,
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (built.error || built.status !== 0) {
    throw new Error(`Failed building @nimiplatform/sdk: ${built.error?.message || `exit ${built.status}`}`);
  }
}

async function loadSDKModules() {
  ensureSDKBuilt();
  const imp = (rel) => import(pathToFileURL(path.join(sdkDistRoot, rel)).href);
  const [
    nodeGrpc,
    runtimeHost,
    runtimeIndex,
    coreAI,
    generation,
    types,
    pbCommon,
    pbCap,
    pbAI,
    pbConnector,
    pbExtExec,
    pbStruct,
  ] = await Promise.all([
    imp('runtime/node-grpc.js'),
    imp('runtime/host.js'),
    imp('runtime/index.js'),
    imp('core/ai/index.js'),
    imp('features/generation/index.js'),
    imp('types/index.js'),
    imp('core-generated/runtime-protobuf/runtime/v1/common.js'),
    imp('core-generated/runtime-protobuf/runtime/v1/capability_configuration.js'),
    imp('core-generated/runtime-protobuf/runtime/v1/ai.js'),
    imp('core-generated/runtime-protobuf/runtime/v1/connector.js'),
    imp('core-generated/runtime-protobuf/runtime/v1/external_executor.js'),
    imp('core-generated/runtime-protobuf/google/protobuf/struct.js'),
  ]);
  return {
    nodeGrpc,
    runtimeHost,
    runtimeIndex,
    coreAI,
    generation,
    types,
    pbCommon,
    pbCap,
    pbAI,
    pbConnector,
    pbExtExec,
    pbStruct,
  };
}

function buildFrozenAcceptanceBinary(tempRoot) {
  const binaryName = process.platform === 'win32' ? 'nimi-north-star.exe' : 'nimi-north-star';
  const binaryPath = path.join(tempRoot, binaryName);
  const result = spawnSync(
    'go',
    [
      '-C',
      'runtime',
      'test',
      '-c',
      '-tags',
      'nimi_acceptance_local_mock',
      '-o',
      binaryPath,
      './internal/conformance',
    ],
    {
      cwd: repoRoot,
      env: process.env,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `Failed building frozen acceptance binary: ${result.error?.message || result.stderr || result.stdout || `exit ${result.status}`}`,
    );
  }
  return binaryPath;
}

async function startAcceptanceHost(binaryPath, stateDir) {
  const child = spawn(
    binaryPath,
    ['-test.v', '-test.run', '^TestNorthStarAcceptanceHost$', '-test.timeout', '10m'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        NIMI_NORTH_STAR_STATE_DIR: stateDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  let stderrBuf = '';
  let stdoutBuf = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk;
    if (process.env.NIMI_NORTH_STAR_LOG === '1') {
      process.stderr.write(chunk);
    }
  });

  const ready = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Timed out waiting for acceptance host readiness.\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`));
    }, 30_000);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Acceptance host exited before ready (code=${code}, signal=${signal}).\nstdout:\n${stdoutBuf}\nstderr:\n${stderrBuf}`));
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      for (const line of stdoutBuf.split(/\r?\n/u)) {
        const prefix = 'NIMI_NORTH_STAR_READY ';
        if (line.startsWith(prefix)) {
          try {
            const parsed = JSON.parse(line.slice(prefix.length));
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(parsed);
            }
          } catch (parseErr) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error(`Malformed NIMI_NORTH_STAR_READY payload: ${parseErr.message}`));
            }
          }
        }
      }
    });
  });

  const stop = async () => {
    if (child.exitCode !== null) return;
    try {
      await fetch(`http://${ready.controlAddr}/shutdown`, { method: 'POST' });
    } catch {
      // Fallback to signal below.
    }
    const exited = await new Promise((resolve) => {
      if (child.exitCode !== null) {
        resolve(true);
        return;
      }
      const timeout = setTimeout(() => resolve(false), 5_000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    if (!exited && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(), 3_000);
        child.once('exit', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
  };

  return {
    child,
    ready,
    stop,
    getLogs: () => ({ stdout: stdoutBuf, stderr: stderrBuf }),
    async deleteArtifact(artifactId) {
      const resp = await fetch(`http://${ready.controlAddr}/delete-artifact?id=${encodeURIComponent(artifactId)}`, {
        method: 'POST',
      });
      const json = await resp.json();
      assert.equal(resp.status, 200, `deleteArtifact HTTP ${resp.status}: ${JSON.stringify(json)}`);
      assert.equal(json.deleted, true);
      return json;
    },
    async inspectJobBodies() {
      const resp = await fetch(`http://${ready.controlAddr}/inspect-job-bodies`);
      assert.equal(resp.status, 200);
      return resp.json();
    },
  };
}

async function upsertAppAIConfig(client, appId, capabilities) {
  const existing = await client.getAppAIConfig({
    owner: { owner: { oneofKind: 'app', app: { appId } } },
    configRef: '',
    includeRecords: false,
  });
  const expectedRevision = existing.revision || '0';
  const saved = await client.overwriteAppAIConfig({
    expectedRevision,
    config: {
      owner: { owner: { oneofKind: 'app', app: { appId } } },
      capabilities,
    },
  });
  assert.equal(saved.committed, true, `overwriteAppAIConfig(${appId}) was not committed: ${JSON.stringify(saved)}`);
  return saved;
}

async function waitForJobTerminal(client, jobId, sdk, timeoutMs = 20_000) {
  const { ScenarioJobStatus } = sdk.pbAI;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await client.getScenarioJob({ jobId });
    const job = res.job;
    assert.ok(job, `getScenarioJob(${jobId}) returned empty job`);
    if (
      job.status === ScenarioJobStatus.COMPLETED
      || job.status === ScenarioJobStatus.FAILED
      || job.status === ScenarioJobStatus.TIMEOUT
      || job.status === ScenarioJobStatus.CANCELED
    ) {
      return res;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ScenarioJob ${jobId} terminal state`);
}

function sendWSTextFrame(socket, text) {
  if (!socket || socket.destroyed) return;
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    throw new Error(`WS mock text frame too large: ${payload.length}`);
  }
  socket.write(Buffer.concat([header, payload]));
}

async function readScenarioArtifactBytes(client, artifact) {
  assert.ok(artifact, 'ScenarioArtifact is missing');
  assert.ok(artifact.artifactId, `ScenarioArtifact missing artifactId: ${JSON.stringify(artifact)}`);
  if (artifact.bytes && artifact.bytes.length > 0) {
    return Buffer.from(artifact.bytes);
  }
  const read = await client.readArtifactBytes({ artifactId: artifact.artifactId });
  assert.ok(read?.bytes && read.bytes.length > 0, `ReadArtifactBytes(${artifact.artifactId}) returned empty bytes`);
  return Buffer.from(read.bytes);
}

function makeDeferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function runLocalMock(options) {
  const sdk = await loadSDKModules();
  const {
    pbCommon: {
      MediaInputRole,
      MediaKind,
      RejectionLayer,
      ToolChoiceMode,
      ToolSpecKind,
      VerificationState,
    },
    pbCap: { CloudModelTargetSource },
    pbAI: {
      ExecutionMode,
      ReasoningActivation,
      ReasoningEffort,
      ReasoningPresentation,
      ResponseFormatKind,
      ScenarioJobStatus,
      ScenarioType,
    },
    pbConnector: { ConnectorAuthKind, ConnectorModelListMode },
    pbExtExec: {
      ExternalComfyValueType,
      ExternalExecutorAdapterKind,
      ExternalExecutorAuthKind,
      ExternalExecutorLocality,
    },
    pbStruct: { Struct, Value },
  } = sdk;

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nimi-north-star-'));
  let binaryPath = options.binaryPath ? path.resolve(repoRoot, options.binaryPath) : '';
  let host = null;
  let openaiMock = null;
  let comfyMock = null;
  let ollamaMock = null;
  const sliceResults = [];

  try {
    if (binaryPath) {
      if (!fs.existsSync(binaryPath)) {
        throw new Error(`Supplied --binary does not exist: ${binaryPath}`);
      }
    } else {
      binaryPath = buildFrozenAcceptanceBinary(tempRoot);
    }

    const binaryShaBefore = sha256File(binaryPath);
    const stateDir = path.join(tempRoot, 'state');
    host = await startAcceptanceHost(binaryPath, stateDir);

    const desktopAppId = host.ready.desktopAppId;
    const localAppId = host.ready.localAppId;
    const accountId = host.ready.accountId;

    const rawTransport = sdk.nodeGrpc.createRuntimeNodeGrpcTransport({ endpoint: host.ready.grpcAddr });
    const transport = {
      unary: (req) => rawTransport.unary({
        ...req,
        metadata: { appId: desktopAppId, ...(req.metadata || {}) },
      }),
      serverStream: (req) => rawTransport.serverStream({
        ...req,
        metadata: { appId: desktopAppId, ...(req.metadata || {}) },
      }),
      clientStream: (req) => rawTransport.clientStream({
        ...req,
        metadata: { appId: desktopAppId, ...(req.metadata || {}) },
      }),
    };
    const formalRuntime = new sdk.runtimeIndex.Runtime({
      appId: desktopAppId,
      transport: { type: 'node-grpc', endpoint: host.ready.grpcAddr },
    });
    const localAppTransport = {
      unary: (req) => rawTransport.unary({
        ...req,
        metadata: { appId: localAppId, ...(req.metadata || {}) },
      }),
      serverStream: (req) => rawTransport.serverStream({
        ...req,
        metadata: { appId: localAppId, ...(req.metadata || {}) },
      }),
    };
    const client = sdk.runtimeHost.createNimiHostRuntimeTypedClient(transport);
    const localAppClient = sdk.runtimeHost.createNimiHostRuntimeTypedClient(localAppTransport);

    // Build shared fixtures
    const portraitPng = makeTestPNG(8, 8, 11, 255);
    const outfitPng = makeTestPNG(8, 8, 47, 255);
    const posePng = makeTestPNG(8, 8, 93, 255);
    const maskPng = makeTestPNG(8, 8, 140, 0);
    const openaiOutputPng = makeTestPNG(12, 12, 211, 255);
    const openaiOutputPng2 = makeTestPNG(12, 12, 239, 255);
    assert.notEqual(Buffer.compare(openaiOutputPng, openaiOutputPng2), 0, 'Mock multi-output PNG fixtures must be distinct');
    const comfyOutputPng = makeTestPNG(10, 10, 177, 255);

    // =========================================================================
    // In-process Node Mock OpenAI Upstream Server (Slices 1, 2, 3)
    // =========================================================================
    const openaiState = {
      modelsHits: 0,
      imageEditsRequests: [],
      imageEditGate: null,
      responsesRequests: [],
      chatRequests: [],
      audioTranscriptionHits: 0,
      nextTextBehaviorMode: 'valid-turn1',
    };

    openaiMock = await startHTTPServer(async (req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && urlObj.pathname === '/v1/models') {
        openaiState.modelsHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          object: 'list',
          data: [
            { id: 'img-day0-live-2027', object: 'model', created: 1800000000, owned_by: 'openai' },
            { id: 'gpt-day0-unlisted-2027', object: 'model', created: 1800000000, owned_by: 'openai' },
          ],
        }));
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/v1/images/edits') {
        const bodyBuf = await readBody(req);
        if (openaiState.imageEditGate) {
          await openaiState.imageEditGate.promise;
        }
        const parts = parseMultipart(req.headers['content-type'], bodyBuf);
        const images = [];
        let mask = null;
        let model = '';
        let prompt = '';
        let n = 1;
        for (const p of parts) {
          if (p.name === 'image' || p.name === 'image[]') images.push(p.data);
          else if (p.name === 'mask') mask = p.data;
          else if (p.name === 'model') model = p.data.toString('utf8');
          else if (p.name === 'prompt') prompt = p.data.toString('utf8');
          else if (p.name === 'n') n = Number.parseInt(p.data.toString('utf8'), 10) || 1;
        }
        openaiState.imageEditsRequests.push({ model, prompt, n, images, mask });

        if (prompt.includes('TRIGGER_400_LEAK')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: {
              code: 'invalid_image_payload',
              message: 'Rejected request for Authorization: Bearer sk-secret-123 while reading C:\\Users\\alice\\secret\\key.pem and /Users/alice/private/photo.png',
            },
          }));
          return;
        }

        const outputPngs = [openaiOutputPng, openaiOutputPng2];
        const count = Math.max(1, Math.min(n, outputPngs.length));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: outputPngs.slice(0, count).map((png) => ({ b64_json: png.toString('base64') })),
        }));
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/v1/responses') {
        const raw = (await readBody(req)).toString('utf8');
        const payload = JSON.parse(raw);
        openaiState.responsesRequests.push(payload);
        const model = String(payload.model || '');

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const emit = (ev) => {
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        };
        emit({ type: 'response.created', response: { id: 'resp_ns_1', model, status: 'in_progress' } });

        const mode = openaiState.nextTextBehaviorMode;
        if (mode === 'valid-turn1') {
          emit({ type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'Need Tokyo weather before answering.' });
          emit({ type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc_1', call_id: 'call_ns_weather_1', name: 'lookup_weather' } });
          emit({ type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', call_id: 'call_ns_weather_1', delta: '{"city":"Tokyo"}' });
          emit({ type: 'response.function_call_arguments.done', output_index: 1, item_id: 'fc_1', call_id: 'call_ns_weather_1', name: 'lookup_weather', arguments: '{"city":"Tokyo"}' });
          emit({ type: 'response.completed', response: { id: 'resp_ns_1', model, status: 'completed', usage: { input_tokens: 18, output_tokens: 14 } } });
        } else if (mode === 'valid-turn2') {
          emit({ type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'Formatting strict JSON weather summary.' });
          emit({ type: 'response.output_text.delta', output_index: 1, delta: '{"summary":"Sunny in Tokyo","tempC":22}' });
          emit({ type: 'response.completed', response: { id: 'resp_ns_2', model, status: 'completed', usage: { input_tokens: 28, output_tokens: 16 } } });
        } else if (mode === 'schema-violation') {
          // HTTP 200 OK SSE stream whose final JSON violates strict JSON schema (missing required summary/tempC, unexpected key).
          emit({ type: 'response.output_text.delta', output_index: 0, delta: '{"wrong_field":999}' });
          emit({ type: 'response.completed', response: { id: 'resp_ns_bad_schema', model, status: 'completed', usage: { input_tokens: 10, output_tokens: 8 } } });
        } else if (mode === 'malformed-json') {
          emit({ type: 'response.output_text.delta', output_index: 0, delta: '{not-valid-json' });
          emit({ type: 'response.completed', response: { id: 'resp_ns_bad_json', model, status: 'completed', usage: { input_tokens: 10, output_tokens: 8 } } });
        }
        res.end();
        return;
      }

      if (req.method === 'POST' && urlObj.pathname === '/v1/chat/completions') {
        const raw = (await readBody(req)).toString('utf8');
        const payload = JSON.parse(raw);
        openaiState.chatRequests.push(payload);
        const model = String(payload.model || '');

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (openaiState.nextTextBehaviorMode === 'chat-valid') {
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl_ns_1', model, choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Checking weather via chat dialect.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl_ns_1', model, choices: [{ index: 0, delta: { content: '{"summary":"Clear skies","tempC":21}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 15 } })}\n\n`);
          res.write('data: [DONE]\n\n');
        } else {
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl_ns_bad', model, choices: [{ index: 0, delta: { role: 'assistant', content: '{"unexpected":"schema_violation"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8 } })}\n\n`);
          res.write('data: [DONE]\n\n');
        }
        res.end();
        return;
      }

      if (urlObj.pathname.includes('/audio/transcriptions')) {
        openaiState.audioTranscriptionHits += 1;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'privacy redline violated: local_only audio reached cloud' } }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Unhandled mock path ${req.method} ${urlObj.pathname}` } }));
    });

    // Shared Official OpenAI Connector created once for Slices 1-3
    const createdConn = await client.createConnector({
      provider: 'openai',
      endpoint: `${openaiMock.baseUrl}/v1`,
      label: 'Official OpenAI (North-Star Mock)',
      apiKey: 'sk-northstar-official-mock-key',
      authKind: ConnectorAuthKind.API_KEY,
      credentialJson: '',
      providerAuthProfile: '',
    });
    const openaiConnectorId = createdConn.connector?.connectorId;
    assert.ok(openaiConnectorId, 'createConnector(openai) did not return connectorId');

    // =========================================================================
    // SLICE 1: Official Connector unlisted Day-0 model + 3-image gallery task
    // =========================================================================
    async function runSlice1() {
      const details = {};

      // 1.1 SNAPSHOT mode must make 0 outbound calls; LIVE(forceRefresh: true) discovers unlisted Day-0 model
      const inventory = sdk.runtimeIndex.createNimiRuntimeConnectorInventoryClient({
        connectors: {
          listProviderCatalog: (r) => client.listProviderCatalog(r),
          listConnectors: (r) => client.listConnectors(r),
          listConnectorModels: (r) => client.listConnectorModels(r),
          createConnector: (r) => client.createConnector(r),
          updateConnector: (r) => client.updateConnector(r),
          deleteConnector: (r) => client.deleteConnector(r),
          testConnector: (r) => client.testConnector(r),
        },
      });
      await inventory.listConnectorCatalog(openaiConnectorId);
      assert.equal(openaiState.modelsHits, 0, 'SNAPSHOT ListConnectorModels must make 0 outbound HTTP calls');

      const liveModelsResp = await client.listConnectorModels({
        connectorId: openaiConnectorId,
        pageSize: 100,
        pageToken: '',
        mode: ConnectorModelListMode.LIVE,
        forceRefresh: true,
      });
      assert.equal(openaiState.modelsHits, 1, 'LIVE(forceRefresh: true) must call /v1/models');
      const liveImgModel = liveModelsResp.models.find((m) => m.providerModelId === 'img-day0-live-2027');
      assert.ok(liveImgModel, 'LIVE discovery did not return unlisted "img-day0-live-2027"');
      assert.equal(liveImgModel.targetSource, CloudModelTargetSource.DISCOVERED);
      assert.equal(liveImgModel.verificationState, VerificationState.UNVERIFIED);
      assert.equal(liveImgModel.contextWindowTokens, undefined, 'unlisted model contextWindowTokens must remain undefined');
      details.liveDiscoveryModel = liveImgModel.providerModelId;

      // 1.2 DIRECT unlisted model "img-day0-unlisted-2027" + 3 ordered refs + mask + post-submit artifact 0 deletion
      const directImageIntent = sdk.coreAI.createNimiCloudAIConfigCapabilityIntent({
        capabilityContract: 'image.generate',
        connectorRef: openaiConnectorId,
        target: {
          provider: 'openai',
          modelId: 'img-day0-unlisted-2027',
          wireDialect: 'openai.images',
          targetSource: 'direct',
        },
      });
      await upsertAppAIConfig(client, desktopAppId, [directImageIntent]);

      const uploadPng = async (bytes) => {
        const up = await client.putArtifact({ mimeType: 'image/png', data: new Uint8Array(bytes) });
        assert.ok(up.artifactId, 'putArtifact returned empty artifactId');
        return up.artifactId;
      };
      const artPortrait = await uploadPng(portraitPng);
      const artOutfit = await uploadPng(outfitPng);
      const artPose = await uploadPng(posePng);
      const artMask = await uploadPng(maskPng);

      // Hold the upstream HTTP handler until we confirm artifact 0 is deleted from RuntimeArtifactStore!
      const deleteBarrier = makeDeferred();
      openaiState.imageEditGate = deleteBarrier;

      const directScenario = sdk.generation.createNimiImageGenerationScenario({
        kind: 'image',
        count: 2,
        prompt: 'ai-pose-gallery-zh: portrait + outfit + pose with mask',
        inputs: [
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artPortrait } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artOutfit } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artPose } },
          { role: 'mask', mediaKind: 'image', ref: { artifactId: artMask } },
        ],
      });
      const submitReq = sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
        { appId: desktopAppId, subjectUserId: accountId },
        { scenario: directScenario, requestId: 'ns-slice1-direct', idempotencyKey: 'ns-slice1-direct-idem' },
      );

      let completedDirect;
      try {
        const submitted = await client.submitScenarioJob(submitReq);
        const jobId = submitted.job?.jobId;
        assert.ok(jobId, 'SubmitScenarioJob(DIRECT) returned empty jobId');

        // Delete source artifact 0 after job submission while the mock upstream HTTP handler is gated in flight!
        await host.deleteArtifact(artPortrait);
        await assert.rejects(
          () => client.readArtifactBytes({ artifactId: artPortrait }),
          (err) => {
            assert.equal(err?.reasonCode, sdk.types.ReasonCode.ARTIFACT_NOT_FOUND);
            return true;
          },
          'Deleted source artifact 0 must no longer be readable via ReadArtifactBytes',
        );

        // Confirm Runtime snapshotted private input bodies into JobBodyStore before completion.
        const bodiesWhileRunning = await host.inspectJobBodies();
        assert.ok(
          bodiesWhileRunning.unpublishedJobCandidateCount >= 4,
          `Expected >= 4 private JobBodyStore input snapshots while running, got ${JSON.stringify(bodiesWhileRunning)}`,
        );

        deleteBarrier.resolve();
        openaiState.imageEditGate = null;

        completedDirect = await waitForJobTerminal(client, jobId, sdk);
      } finally {
        deleteBarrier.resolve();
        openaiState.imageEditGate = null;
      }

      assert.equal(
        completedDirect.job.status,
        ScenarioJobStatus.COMPLETED,
        `DIRECT 3-image job failed: ${JSON.stringify(completedDirect.job)}`,
      );
      assert.equal(openaiState.imageEditsRequests.length, 1);
      const directUpstream = openaiState.imageEditsRequests[0];
      assert.equal(directUpstream.model, 'img-day0-unlisted-2027');
      assert.equal(directUpstream.n, 2, `Expected n=2 upstream, got ${directUpstream.n}`);
      assert.equal(directUpstream.images.length, 3, `Expected 3 reference images upstream, got ${directUpstream.images.length}`);
      assert.equal(Buffer.compare(directUpstream.images[0], portraitPng), 0, 'Reference image 0 (portrait) bytes mismatch or reordered');
      assert.equal(Buffer.compare(directUpstream.images[1], outfitPng), 0, 'Reference image 1 (outfit) bytes mismatch or reordered');
      assert.equal(Buffer.compare(directUpstream.images[2], posePng), 0, 'Reference image 2 (pose) bytes mismatch or reordered');
      assert.ok(directUpstream.mask, 'Mask PNG missing at upstream');
      assert.equal(Buffer.compare(directUpstream.mask, maskPng), 0, 'Mask PNG bytes mismatch');

      const directArts = await client.getScenarioArtifacts({ jobId: completedDirect.job.jobId });
      assert.equal(directArts.artifacts.length, 2, `Expected 2 output PNG artifacts for n=2, got ${directArts.artifacts.length}`);
      const expectedOutputs = [openaiOutputPng, openaiOutputPng2];
      for (let idx = 0; idx < expectedOutputs.length; idx++) {
        assert.equal(
          directArts.artifacts[idx].mimeType,
          'image/png',
          `Expected image/png mimeType on output ${idx}, got ${directArts.artifacts[idx].mimeType}`,
        );
        const outBytes = await readScenarioArtifactBytes(client, directArts.artifacts[idx]);
        assert.ok(isValidPNG(outBytes), `Output artifact ${idx} is not a valid PNG`);
        assert.equal(Buffer.compare(outBytes, expectedOutputs[idx]), 0, `Output PNG ${idx} bytes mismatch`);
      }

      // Assert private unpublished JobBodyStore input bodies are cleaned up after terminal state
      const bodiesAfterDirect = await host.inspectJobBodies();
      assert.equal(
        bodiesAfterDirect.unpublishedJobCandidateCount,
        0,
        `Private unpublished JobBodyStore bodies leaked after completion: ${JSON.stringify(bodiesAfterDirect)}`,
      );
      for (let idx = 0; idx < directArts.artifacts.length; idx++) {
        assert.ok(
          bodiesAfterDirect.publishedJobOutputIds.includes(directArts.artifacts[idx].artifactId),
          `Expected completed output artifact ${idx} (${directArts.artifacts[idx].artifactId}) in publishedJobOutputIds: ${JSON.stringify(bodiesAfterDirect)}`,
        );
      }
      details.directModel = 'img-day0-unlisted-2027';
      details.directMultiOutputCount = directArts.artifacts.length;
      details.directRefOrderVerified = true;
      details.sourceArtifact0DeletedBeforeUpstreamResponse = true;
      details.jobBodiesCleaned = true;

      // 1.3 DISCOVERED unlisted model "img-day0-live-2027" execution proof
      const discoveredImageIntent = sdk.coreAI.createNimiCloudAIConfigCapabilityIntent({
        capabilityContract: 'image.generate',
        connectorRef: openaiConnectorId,
        target: {
          provider: 'openai',
          modelId: 'img-day0-live-2027',
          wireDialect: 'openai.images',
          targetSource: 'discovered',
        },
      });
      await upsertAppAIConfig(client, desktopAppId, [discoveredImageIntent]);

      const artPortrait2 = await uploadPng(portraitPng);
      const discScenario = sdk.generation.createNimiImageGenerationScenario({
        kind: 'image',
        prompt: 'ai-pose-gallery-zh: discovered model 3-ref check',
        inputs: [
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artPortrait2 } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artOutfit } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artPose } },
          { role: 'mask', mediaKind: 'image', ref: { artifactId: artMask } },
        ],
      });
      const discSubmit = await client.submitScenarioJob(
        sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
          { appId: desktopAppId, subjectUserId: accountId },
          { scenario: discScenario, requestId: 'ns-slice1-disc', idempotencyKey: 'ns-slice1-disc-idem' },
        ),
      );
      const discTerminal = await waitForJobTerminal(client, discSubmit.job.jobId, sdk);
      assert.equal(discTerminal.job.status, ScenarioJobStatus.COMPLETED, `DISCOVERED job failed: ${JSON.stringify(discTerminal.job)}`);
      const discUpstream = openaiState.imageEditsRequests[1];
      assert.equal(discUpstream.model, 'img-day0-live-2027');
      assert.equal(discUpstream.images.length, 3);
      assert.equal(Buffer.compare(discUpstream.images[0], portraitPng), 0);
      assert.equal(Buffer.compare(discUpstream.images[1], outfitPng), 0);
      assert.equal(Buffer.compare(discUpstream.images[2], posePng), 0);
      assert.equal(Buffer.compare(discUpstream.mask, maskPng), 0);
      details.discoveredModelDispatched = 'img-day0-live-2027';

      // 1.4 Structured ExecutionDiagnostic on upstream HTTP 400 containing secret + local paths
      const badScenario = sdk.generation.createNimiImageGenerationScenario({
        kind: 'image',
        prompt: 'TRIGGER_400_LEAK',
        inputs: [
          { role: 'reference', mediaKind: 'image', ref: { artifactId: artPortrait2 } },
        ],
      });
      const scenarioJobClient = {
        submitScenarioJob: (r) => client.submitScenarioJob(r),
        getScenarioJob: (r) => client.getScenarioJob(r),
        cancelScenarioJob: (r) => client.cancelScenarioJob(r),
        subscribeScenarioJobEvents: (r) => client.subscribeScenarioJobEvents(r),
        getScenarioArtifacts: (r) => client.getScenarioArtifacts(r),
      };
      let caughtDiagnostic = null;
      await assert.rejects(
        sdk.runtimeIndex.runNimiRuntimeScenarioJob({
          ai: scenarioJobClient,
          request: sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
            { appId: desktopAppId, subjectUserId: accountId },
            { scenario: badScenario, requestId: 'ns-slice1-400', idempotencyKey: 'ns-slice1-400-idem' },
          ),
        }),
        (err) => {
          const diag = sdk.types.readNimiExecutionDiagnostic(err);
          assert.ok(diag, `Expected structured ExecutionDiagnostic on HTTP 400 failure, got: ${err?.message}`);
          assert.equal(diag.layer, 'upstream_or_engine', `Expected layer=upstream_or_engine, got ${JSON.stringify(diag)}`);
          assert.equal(diag.upstreamStatus, 400, `Expected upstreamStatus=400, got ${JSON.stringify(diag)}`);
          assert.equal(diag.retryable, false, `Expected retryable=false, got ${JSON.stringify(diag)}`);
          assert.ok(typeof diag.upstreamMessage === 'string' && diag.upstreamMessage.length > 0, 'upstreamMessage must be non-empty');
          assert.ok(Buffer.byteLength(diag.upstreamMessage, 'utf8') <= 256, `upstreamMessage exceeded 256B: ${Buffer.byteLength(diag.upstreamMessage, 'utf8')}`);
          for (const leaked of ['sk-secret-123', 'Bearer sk-secret-123', 'C:\\Users\\alice', '/Users/alice']) {
            assert.equal(
              diag.upstreamMessage.includes(leaked),
              false,
              `Sanitized upstreamMessage leaked "${leaked}": ${diag.upstreamMessage}`,
            );
          }
          caughtDiagnostic = diag;
          return true;
        },
      );
      const bodiesAfter400 = await host.inspectJobBodies();
      assert.equal(
        bodiesAfter400.unpublishedJobCandidateCount,
        0,
        `Private unpublished input bodies must be cleaned up on FAILED job too: ${JSON.stringify(bodiesAfter400)}`,
      );
      details.http400Diagnostic = caughtDiagnostic;
      return details;
    }

    // =========================================================================
    // SLICE 2: Unlisted Day-0 DIRECT model streaming Tools + Reasoning + Strict JSON Schema
    // =========================================================================
    async function runSlice2() {
      const details = {};
      const day0Model = 'gpt-day0-unlisted-2027';

      const toolSchema = Struct.fromJson({
        type: 'object',
        additionalProperties: false,
        properties: { city: { type: 'string' } },
        required: ['city'],
      });
      const outputSchema = Struct.fromJson({
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string' },
          tempC: { type: 'number' },
        },
        required: ['summary', 'tempC'],
      });

      const bindTextDialect = async (wireDialect) => {
        const textIntent = sdk.coreAI.createNimiCloudAIConfigCapabilityIntent({
          capabilityContract: 'text.generate',
          connectorRef: openaiConnectorId,
          target: {
            provider: 'openai',
            modelId: day0Model,
            wireDialect,
            targetSource: 'direct',
          },
        });
        await upsertAppAIConfig(client, desktopAppId, [textIntent]);
        const cfg = await client.getAppAIConfig({
          owner: { owner: { oneofKind: 'app', app: { appId: desktopAppId } } },
          configRef: '',
          includeRecords: false,
        });
        const sel = cfg.effectiveSelections.find((s) => s.capabilityContract === 'text.generate');
        assert.ok(sel, 'Missing AIConfigEffectiveSelection for text.generate');
        assert.equal(sel.verificationState, VerificationState.UNVERIFIED, `Expected UNVERIFIED for unlisted DIRECT model, got ${sel.verificationState}`);
        assert.equal(sel.capabilityProfile?.contextWindowTokens, undefined, `Expected context_window_tokens unset (undefined, never 32768), got ${sel.capabilityProfile?.contextWindowTokens}`);
        const projected = sdk.coreAI.projectCapabilityProfile(sel.capabilityProfile);
        assert.equal(projected?.contextWindowTokens, undefined, 'SDK projectCapabilityProfile must keep unknown contextWindowTokens undefined');
        return sel;
      };

      const collectStream = async (messages) => {
        const events = [];
        let text = '';
        let reasoning = '';
        const toolCalls = [];
        let completed = null;
        let failed = null;

        const stream = client.streamScenario({
          head: {
            appId: desktopAppId,
            subjectUserId: accountId,
            timeoutMs: 15_000,
          },
          scenarioType: ScenarioType.TEXT_GENERATE,
          executionMode: ExecutionMode.STREAM,
          spec: {
            spec: {
              oneofKind: 'textGenerate',
              textGenerate: {
                input: messages,
                systemPrompt: '',
                tools: [
                  {
                    kind: ToolSpecKind.FUNCTION,
                    name: 'lookup_weather',
                    description: 'Lookup weather by city',
                    inputSchema: toolSchema,
                    providerToolId: '',
                  },
                ],
                toolChoice: ToolChoiceMode.AUTO,
                toolChoiceName: '',
                reasoning: {
                  activation: ReasoningActivation.REQUIRED,
                  intensity: { oneofKind: 'effort', effort: ReasoningEffort.MEDIUM },
                  presentation: ReasoningPresentation.SUMMARY,
                },
                responseFormat: {
                  kind: ResponseFormatKind.JSON_SCHEMA,
                  schemaName: 'weather_summary',
                  schemaDescription: 'Structured weather summary',
                  jsonSchema: outputSchema,
                  strict: true,
                },
                stop: [],
              },
            },
          },
          extensions: [],
        });

        for await (const ev of stream) {
          events.push(ev);
          if (ev.payload.oneofKind === 'delta') {
            const d = ev.payload.delta.delta;
            if (d.oneofKind === 'textOutputItem') {
              const item = d.textOutputItem.delta;
              if (item.oneofKind === 'text') text += item.text.text;
              if (item.oneofKind === 'reasoningSummary') reasoning += item.reasoningSummary.text;
              if (item.oneofKind === 'toolCall') toolCalls.push(item.toolCall);
            }
          } else if (ev.payload.oneofKind === 'completed') {
            completed = ev.payload.completed;
          } else if (ev.payload.oneofKind === 'failed') {
            failed = ev.payload.failed;
          }
        }
        return { events, text, reasoning, toolCalls, completed, failed };
      };

      // 2.1 Bind openai.responses + check UNVERIFIED + unset context_window_tokens
      await bindTextDialect('openai.responses');

      // Multi-turn streaming Turn 1: reasoning + tool call
      openaiState.nextTextBehaviorMode = 'valid-turn1';
      const turn1 = await collectStream([
        { role: 'user', content: 'Check weather in Tokyo and return strict JSON', name: '', parts: [], turnItems: [] },
      ]);
      assert.equal(turn1.failed, null, `Turn 1 unexpectedly failed: ${JSON.stringify(turn1.failed)}`);
      assert.ok(turn1.completed, 'Turn 1 missing COMPLETED event');
      assert.ok(turn1.reasoning.includes('Need Tokyo weather'), `Turn 1 reasoning missing: "${turn1.reasoning}"`);
      assert.equal(turn1.toolCalls.length, 1, `Expected 1 tool call on Turn 1, got ${turn1.toolCalls.length}`);
      assert.equal(turn1.toolCalls[0].name, 'lookup_weather');
      assert.deepEqual(JSON.parse(turn1.toolCalls[0].argumentsJson), { city: 'Tokyo' });
      const turn1Wire = openaiState.responsesRequests.at(-1);
      assert.equal(turn1Wire?.model, day0Model);
      assert.ok(Array.isArray(turn1Wire?.tools) && turn1Wire.tools.some((t) => t.name === 'lookup_weather'), `Expected tools forwarded on /v1/responses: ${JSON.stringify(turn1Wire)}`);
      assert.ok(turn1Wire?.reasoning, `Expected reasoning forwarded on /v1/responses: ${JSON.stringify(turn1Wire)}`);
      assert.equal(turn1Wire?.text?.format?.type, 'json_schema', `Expected strict json_schema forwarded on /v1/responses: ${JSON.stringify(turn1Wire?.text)}`);
      assert.equal(turn1Wire?.text?.format?.strict, true, `Expected strict:true on /v1/responses: ${JSON.stringify(turn1Wire?.text)}`);

      // Multi-turn streaming Turn 2: pass assistant toolCall + toolResult -> strict JSON Schema output
      openaiState.nextTextBehaviorMode = 'valid-turn2';
      const turn2 = await collectStream([
        { role: 'user', content: 'Check weather in Tokyo and return strict JSON', name: '', parts: [], turnItems: [] },
        {
          role: 'assistant',
          content: '',
          name: '',
          parts: [],
          turnItems: [
            {
              item: {
                oneofKind: 'output',
                output: {
                  item: {
                    oneofKind: 'toolCall',
                    toolCall: turn1.toolCalls[0],
                  },
                },
              },
            },
          ],
        },
        {
          role: 'tool',
          content: '',
          name: '',
          parts: [],
          turnItems: [
            {
              item: {
                oneofKind: 'toolResult',
                toolResult: {
                  toolCallId: turn1.toolCalls[0].id,
                  toolName: 'lookup_weather',
                  result: Value.fromJson({ condition: 'Sunny', tempC: 22 }),
                  isError: false,
                  preliminary: false,
                  dynamic: false,
                },
              },
            },
          ],
        },
      ]);
      assert.equal(turn2.failed, null, `Turn 2 unexpectedly failed: ${JSON.stringify(turn2.failed)}`);
      assert.ok(turn2.completed, 'Turn 2 missing COMPLETED event');
      assert.ok(turn2.reasoning.includes('strict JSON'), `Turn 2 reasoning missing: "${turn2.reasoning}"`);
      const parsedTurn2 = JSON.parse(turn2.text);
      assert.deepEqual(parsedTurn2, { summary: 'Sunny in Tokyo', tempC: 22 });
      assert.equal(openaiState.responsesRequests.at(-1)?.model, day0Model);

      // 2.2 Schema-violating HTTP 200 OK response MUST fail with REJECTION_LAYER_WIRE_DECODE!
      const assertWireDecodeRejection = async (mode, label) => {
        openaiState.nextTextBehaviorMode = mode;
        let streamRes = null;
        let thrownErr = null;
        try {
          streamRes = await collectStream([
            { role: 'user', content: `Trigger ${label}`, name: '', parts: [], turnItems: [] },
          ]);
        } catch (err) {
          thrownErr = err;
        }
        if (thrownErr) {
          const diag = sdk.types.readNimiExecutionDiagnostic(thrownErr);
          assert.ok(diag, `${label}: expected ExecutionDiagnostic on thrown error, got ${thrownErr.message}`);
          assert.equal(diag.layer, 'wire_decode', `${label}: expected wire_decode, got ${JSON.stringify(diag)}`);
          return diag;
        }
        assert.ok(
          streamRes?.failed,
          `${label}: expected stream FAILED event with REJECTION_LAYER_WIRE_DECODE, but got completed=${JSON.stringify(streamRes?.completed)} text=${JSON.stringify(streamRes?.text)}`,
        );
        assert.equal(
          streamRes.failed.diagnostic?.layer,
          RejectionLayer.WIRE_DECODE,
          `${label}: expected RejectionLayer.WIRE_DECODE, got ${JSON.stringify(streamRes.failed)}`,
        );
        return streamRes.failed.diagnostic;
      };

      const schemaViolationDiag = await assertWireDecodeRejection('schema-violation', 'openai.responses schema-violation');
      const malformedJsonDiag = await assertWireDecodeRejection('malformed-json', 'openai.responses malformed-json');

      // 2.3 Also exercise openai.chat_completions with the same unlisted DIRECT model + wire-decode rejection
      await bindTextDialect('openai.chat_completions');
      openaiState.nextTextBehaviorMode = 'chat-valid';
      const chatTurn = await collectStream([
        { role: 'user', content: 'Chat completions weather summary', name: '', parts: [], turnItems: [] },
      ]);
      assert.equal(chatTurn.failed, null, `chat_completions failed: ${JSON.stringify(chatTurn.failed)}`);
      assert.ok(chatTurn.completed, 'chat_completions missing COMPLETED event');
      assert.deepEqual(JSON.parse(chatTurn.text), { summary: 'Clear skies', tempC: 21 });
      const chatWire = openaiState.chatRequests.at(-1);
      assert.equal(chatWire?.model, day0Model);
      assert.ok(Array.isArray(chatWire?.tools) && chatWire.tools.length === 1, `Expected tools forwarded on /v1/chat/completions: ${JSON.stringify(chatWire)}`);
      assert.equal(chatWire?.response_format?.type, 'json_schema', `Expected json_schema forwarded on /v1/chat/completions: ${JSON.stringify(chatWire?.response_format)}`);
      assert.equal(chatWire?.response_format?.json_schema?.strict, true, `Expected strict:true on /v1/chat/completions: ${JSON.stringify(chatWire?.response_format)}`);

      await assertWireDecodeRejection('chat-schema-violation', 'openai.chat_completions schema-violation');

      details.directModel = day0Model;
      details.verificationState = 'UNVERIFIED';
      details.contextWindowTokens = null;
      details.dialectsVerified = ['openai.responses', 'openai.chat_completions'];
      details.wireDecodeVerified = {
        schemaViolation: RejectionLayer[schemaViolationDiag.layer] || schemaViolationDiag.layer,
        malformedJson: RejectionLayer[malformedJsonDiag.layer] || malformedJsonDiag.layer,
      };
      return details;
    }

    // =========================================================================
    // SLICE 3: Privacy redline (SpeechTranscribeScenarioSpec.local_only = true)
    // =========================================================================
    async function runSlice3() {
      openaiState.audioTranscriptionHits = 0;
      const wavBytes = new Uint8Array(makeMinimalWAV());
      const cloudSttIntent = sdk.coreAI.createNimiCloudAIConfigCapabilityIntent({
        capabilityContract: 'audio.transcribe',
        connectorRef: openaiConnectorId,
        target: {
          provider: 'openai',
          modelId: 'whisper-1',
          wireDialect: 'openai.audio_transcriptions',
          targetSource: 'catalog',
        },
      });
      await upsertAppAIConfig(client, desktopAppId, [cloudSttIntent]);
      await upsertAppAIConfig(client, localAppId, [cloudSttIntent]);

      // 3a: First-party SubmitScenarioJob with localOnly: true (single inputs[] rail)
      // Public Runtime.generated.uploadArtifact fails closed (matching production public gRPC denial);
      // admitted protected host RuntimeTypedClient uploads over real Node gRPC clientStream.
      await assert.rejects(
        () => formalRuntime.generated.uploadArtifact((async function* () {
          throw new Error('public generated uploadArtifact must fail closed before consuming stream');
        })()),
        (err) => {
          assert.equal(err?.reasonCode, sdk.types.ReasonCode.SDK_RUNTIME_METHOD_UNAVAILABLE);
          assert.equal(err?.actionHint, 'use_admitted_protected_runtime_carrier');
          return true;
        },
        'Public Runtime.generated.uploadArtifact must fail closed with SDK_RUNTIME_METHOD_UNAVAILABLE',
      );
      const fpWavUp = await client.uploadArtifact((async function* () {
        yield {
          payload: {
            oneofKind: 'metadata',
            metadata: {
              appId: desktopAppId,
              subjectUserId: accountId,
              mimeType: 'audio/wav',
              displayName: 'local-only.wav',
            },
          },
        };
        yield {
          payload: {
            oneofKind: 'chunk',
            chunk: {
              sequence: '0',
              bytes: wavBytes,
            },
          },
        };
      })());
      const fpWavArtifactId = fpWavUp.artifact?.artifactId;
      assert.ok(fpWavArtifactId, 'uploadArtifact(audio/wav) returned empty artifactId');
      const sttScenario = sdk.generation.createNimiSpeechTranscriptionScenario({
        kind: 'speech-transcribe',
        mimeType: 'audio/wav',
        language: 'en',
        localOnly: true,
        inputs: [{ role: 'source', mediaKind: 'audio', ref: { artifactId: fpWavArtifactId } }],
      });
      const fpSubmitReq = sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
        { appId: desktopAppId, subjectUserId: accountId },
        { scenario: sttScenario, requestId: 'ns-slice3-fp', idempotencyKey: 'ns-slice3-fp-idem' },
      );

      await assert.rejects(
        () => client.submitScenarioJob(fpSubmitReq),
        (err) => {
          assert.equal(
            err?.reasonCode,
            sdk.types.ReasonCode.AI_ROUTE_UNSUPPORTED,
            `First-party local_only expected AI_ROUTE_UNSUPPORTED, got ${err?.reasonCode} (${err?.message})`,
          );
          return true;
        },
      );

      // 3b: Protected LocalApp SubmitLocalAppScenarioJob with localOnly: true (single inputs[] rail)
      const localAppWavUp = await localAppClient.uploadLocalAppArtifactStream((async function* () {
        yield { payload: { oneofKind: 'metadata', metadata: { mimeType: 'audio/wav' } } };
        yield { payload: { oneofKind: 'chunk', chunk: { sequence: '0', bytes: wavBytes } } };
      })());
      assert.ok(localAppWavUp.artifactId, 'UploadLocalAppArtifactStream(audio/wav) returned empty artifactId');
      await assert.rejects(
        () => localAppClient.submitLocalAppScenarioJob({
          spec: {
            oneofKind: 'speechTranscribe',
            speechTranscribe: {
              mimeType: 'audio/wav',
              language: 'en',
              prompt: '',
              responseFormat: '',
              timestamps: false,
              diarization: false,
              speakerCount: 0,
              localOnly: true,
              inputs: [
                {
                  role: MediaInputRole.SOURCE,
                  mediaKind: MediaKind.AUDIO,
                  ref: {
                    source: { oneofKind: 'artifactId', artifactId: localAppWavUp.artifactId },
                    displayName: 'local-only.wav',
                  },
                },
              ],
            },
          },
          configRef: '',
          clientSubmissionId: '',
        }),
        (err) => {
          assert.equal(
            err?.reasonCode,
            sdk.types.ReasonCode.AI_ROUTE_UNSUPPORTED,
            `LocalApp local_only expected AI_ROUTE_UNSUPPORTED, got ${err?.reasonCode} (${err?.message})`,
          );
          return true;
        },
      );

      assert.equal(
        openaiState.audioTranscriptionHits,
        0,
        `Privacy redline violated: upstream received ${openaiState.audioTranscriptionHits} requests`,
      );
      return {
        firstPartyRejected: 'AI_ROUTE_UNSUPPORTED',
        localAppRejected: 'AI_ROUTE_UNSUPPORTED',
        upstreamRequests: openaiState.audioTranscriptionHits,
      };
    }

    // =========================================================================
    // SLICE 4: External ComfyUI 3-slot D-09 + Ollama /api/show live unlock
    // =========================================================================
    async function runSlice4() {
      const details = {};

      // 4A: Mock ComfyUI Server with 3 independent slots: reference.image.0, reference.image.1, mask.image
      const comfyState = {
        uploads: [],
        prompts: [],
        promptIds: [],
        wsClientIds: [],
        wsByClientId: new Map(),
      };
      comfyMock = await startHTTPServer(async (req, res) => {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        if (req.method === 'GET' && urlObj.pathname === '/system_stats') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ system: { comfyui_version: '0.46.0', os: 'mock' }, devices: [{ name: 'MockGPU', type: 'cuda' }] }));
          return;
        }
        if (req.method === 'GET' && urlObj.pathname === '/object_info') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            KSampler: {},
            CLIPTextEncode: {},
            LoadImage: {},
            SaveImage: {},
          }));
          return;
        }
        if (req.method === 'POST' && urlObj.pathname === '/upload/image') {
          const bodyBuf = await readBody(req);
          const parts = parseMultipart(req.headers['content-type'], bodyBuf);
          let subfolder = '';
          let imageData = null;
          let filename = '';
          for (const p of parts) {
            if (p.name === 'subfolder') subfolder = p.data.toString('utf8');
            if (p.name === 'image') {
              imageData = p.data;
              filename = p.filename || `upload-${comfyState.uploads.length}.png`;
            }
          }
          const idx = comfyState.uploads.length;
          const storedName = `slot-upload-${idx}-${filename}`;
          const loadRef = subfolder ? `${subfolder}/${storedName}` : storedName;
          comfyState.uploads.push({ idx, storedName, subfolder, loadRef, data: imageData });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: storedName, subfolder, type: 'input' }));
          return;
        }
        if (req.method === 'POST' && urlObj.pathname === '/prompt') {
          const payload = JSON.parse((await readBody(req)).toString('utf8'));
          comfyState.prompts.push(payload);
          const promptId = `pid-northstar-comfy-${comfyState.prompts.length}`;
          comfyState.promptIds.push(promptId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: promptId, number: comfyState.prompts.length, node_errors: {} }));
          const wsSock = comfyState.wsByClientId.get(payload.client_id);
          if (wsSock) {
            setTimeout(() => {
              sendWSTextFrame(wsSock, JSON.stringify({
                type: 'execution_success',
                data: { prompt_id: promptId },
              }));
            }, 15);
          }
          return;
        }
        if (req.method === 'GET' && urlObj.pathname.startsWith('/history/')) {
          const requestedPromptId = urlObj.pathname.slice('/history/'.length);
          if (comfyState.promptIds.includes(requestedPromptId)) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              [requestedPromptId]: {
                outputs: {
                  '9': { images: [{ filename: 'comfy-out.png', subfolder: '', type: 'output' }] },
                },
                status: { status_str: 'success', completed: true },
              },
            }));
            return;
          }
        }
        if (req.method === 'GET' && urlObj.pathname === '/view') {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(comfyOutputPng);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      comfyMock.server.on('upgrade', (req, socket) => {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        const wsKey = req.headers['sec-websocket-key'];
        if (urlObj.pathname !== '/ws' || typeof wsKey !== 'string' || !wsKey) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const accept = crypto
          .createHash('sha1')
          .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest('base64');
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
        );
        const clientId = urlObj.searchParams.get('clientId') || '';
        if (clientId) {
          comfyState.wsClientIds.push(clientId);
          comfyState.wsByClientId.set(clientId, socket);
        }
        socket.on('error', () => {});
        socket.on('close', () => {
          if (clientId && comfyState.wsByClientId.get(clientId) === socket) {
            comfyState.wsByClientId.delete(clientId);
          }
        });
      });
      const rawCloseComfy = comfyMock.close;
      comfyMock.close = async () => {
        for (const sock of comfyState.wsByClientId.values()) {
          sock.destroy();
        }
        comfyState.wsByClientId.clear();
        await rawCloseComfy();
      };

      const comfyExec = await client.createExternalExecutor({
        displayName: 'North-Star ComfyUI Mock',
        adapterKind: ExternalExecutorAdapterKind.COMFYUI_SERVER,
        locality: ExternalExecutorLocality.SAME_HOST,
        baseUrl: comfyMock.baseUrl,
        authKind: ExternalExecutorAuthKind.NONE,
        bearerToken: '',
      });
      const comfyExecId = comfyExec.executor?.executorId;
      assert.ok(comfyExecId, 'CreateExternalExecutor(ComfyUI) returned empty executorId');

      const workflowJson = JSON.stringify({
        '3': { class_type: 'KSampler', inputs: { seed: 42, steps: 10 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: 'initial' } },
        '10': { class_type: 'LoadImage', inputs: { image: 'placeholder_ref0.png' } },
        '11': { class_type: 'LoadImage', inputs: { image: 'placeholder_ref1.png' } },
        '12': { class_type: 'LoadImage', inputs: { image: 'placeholder_mask.png' } },
        '9': { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
      });

      const savedComfyTarget = await client.saveExternalTarget({
        executorId: comfyExecId,
        targetId: '',
        displayName: 'ComfyUI 3-Slot D-09 Gallery Workflow',
        capabilityContract: 'image.generate',
        supportedFeatures: ['input.image', 'input.mask'],
        spec: {
          oneofKind: 'comfyWorkflow',
          comfyWorkflow: {
            apiPromptJson: workflowJson,
            inputBindings: [
              { logicalField: 'prompt', nodeId: '6', inputKey: 'text', valueType: ExternalComfyValueType.STRING, required: true, randomizeWhenOmitted: false },
              { logicalField: 'reference.image.0', nodeId: '10', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: true, randomizeWhenOmitted: false },
              { logicalField: 'reference.image.1', nodeId: '11', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: true, randomizeWhenOmitted: false },
              { logicalField: 'mask.image', nodeId: '12', inputKey: 'image', valueType: ExternalComfyValueType.IMAGE_REF, required: true, randomizeWhenOmitted: false },
            ],
            outputBindings: [
              { outputSlot: 'primary_image', nodeId: '9', outputKey: 'images', expectedMimeType: 'image/png', required: true },
            ],
          },
        },
      });
      const comfyTargetId = savedComfyTarget.target?.targetId;
      assert.ok(comfyTargetId, 'SaveExternalTarget(ComfyUI) returned empty targetId');

      await upsertAppAIConfig(client, desktopAppId, [
        {
          capabilityContract: 'image.generate',
          requiredFeatures: [],
          route: {
            oneofKind: 'external',
            external: {
              executorRef: comfyExecId,
              targetRef: comfyTargetId,
            },
          },
        },
      ]);

      const comfyRef0 = makeTestPNG(6, 6, 19, 255);
      const comfyRef1 = makeTestPNG(6, 6, 73, 255);
      const comfyMask = makeTestPNG(6, 6, 205, 0);

      const comfyArt0 = (await client.putArtifact({ mimeType: 'image/png', data: new Uint8Array(comfyRef0) })).artifactId;
      const comfyArt1 = (await client.putArtifact({ mimeType: 'image/png', data: new Uint8Array(comfyRef1) })).artifactId;
      const comfyArtMask = (await client.putArtifact({ mimeType: 'image/png', data: new Uint8Array(comfyMask) })).artifactId;

      const comfyScenario = sdk.generation.createNimiImageGenerationScenario({
        kind: 'image',
        prompt: 'comfyui 3-slot D-09 verification',
        inputs: [
          { role: 'reference', mediaKind: 'image', ref: { artifactId: comfyArt0 } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: comfyArt1 } },
          { role: 'mask', mediaKind: 'image', ref: { artifactId: comfyArtMask } },
        ],
      });
      const comfySub = await client.submitScenarioJob(
        sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
          { appId: desktopAppId, subjectUserId: accountId },
          { scenario: comfyScenario, requestId: 'ns-slice4-comfy', idempotencyKey: 'ns-slice4-comfy-idem' },
        ),
      );
      const comfyTerm = await waitForJobTerminal(client, comfySub.job.jobId, sdk);
      assert.equal(comfyTerm.job.status, ScenarioJobStatus.COMPLETED, `ComfyUI job failed: ${JSON.stringify(comfyTerm.job)}`);

      assert.equal(comfyState.uploads.length, 3, `Expected 3 ComfyUI /upload/image calls, got ${comfyState.uploads.length}`);
      assert.equal(comfyState.prompts.length, 1, `Expected 1 ComfyUI /prompt call, got ${comfyState.prompts.length}`);
      assert.ok(
        comfyState.wsClientIds.includes(comfyState.prompts[0].client_id),
        `Expected WS /ws?clientId=<uuid> connected before POST /prompt (client_id=${comfyState.prompts[0].client_id})`,
      );
      const submittedGraph = comfyState.prompts[0].prompt;
      const node10Ref = submittedGraph['10']?.inputs?.image;
      const node11Ref = submittedGraph['11']?.inputs?.image;
      const node12Ref = submittedGraph['12']?.inputs?.image;
      const uploadByRef = new Map(comfyState.uploads.map((u) => [u.loadRef, u.data]));

      assert.ok(uploadByRef.has(node10Ref), `Node 10 image "${node10Ref}" was not uploaded`);
      assert.ok(uploadByRef.has(node11Ref), `Node 11 image "${node11Ref}" was not uploaded`);
      assert.ok(uploadByRef.has(node12Ref), `Node 12 image "${node12Ref}" was not uploaded`);
      assert.equal(Buffer.compare(uploadByRef.get(node10Ref), comfyRef0), 0, 'ComfyUI node 10 did not receive exact reference.image.0 bytes');
      assert.equal(Buffer.compare(uploadByRef.get(node11Ref), comfyRef1), 0, 'ComfyUI node 11 did not receive exact reference.image.1 bytes');
      assert.equal(Buffer.compare(uploadByRef.get(node12Ref), comfyMask), 0, 'ComfyUI node 12 did not receive exact mask.image bytes');

      const comfyArts = await client.getScenarioArtifacts({ jobId: comfyTerm.job.jobId });
      assert.equal(comfyArts.artifacts.length, 1);
      const comfyOutBytes = await readScenarioArtifactBytes(client, comfyArts.artifacts[0]);
      assert.ok(isValidPNG(comfyOutBytes), 'ComfyUI output artifact is not a valid PNG');
      assert.equal(Buffer.compare(comfyOutBytes, comfyOutputPng), 0, 'ComfyUI output PNG mismatch');
      details.comfyui3SlotVerified = { node10Ref, node11Ref, node12Ref };

      // 4A-2: ComfyUI Mask-first (MASK, REFERENCE, REFERENCE) regression lock:
      // Submitting MASK before the two REFERENCE images must still bind each
      // CustodyBodyID by (role, media_kind, ordinal) rather than caller index i.
      const comfyMaskFirstScenario = sdk.generation.createNimiImageGenerationScenario({
        kind: 'image',
        prompt: 'comfyui 3-slot mask-first role-ordinal regression check',
        inputs: [
          { role: 'mask', mediaKind: 'image', ref: { artifactId: comfyArtMask } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: comfyArt0 } },
          { role: 'reference', mediaKind: 'image', ref: { artifactId: comfyArt1 } },
        ],
      });
      const comfyMaskFirstSub = await client.submitScenarioJob(
        sdk.generation.buildNimiRuntimeGenerationSubmitRequest(
          { appId: desktopAppId, subjectUserId: accountId },
          { scenario: comfyMaskFirstScenario, requestId: 'ns-slice4-comfy-mask-first', idempotencyKey: 'ns-slice4-comfy-mask-first-idem' },
        ),
      );
      const comfyMaskFirstTerm = await waitForJobTerminal(client, comfyMaskFirstSub.job.jobId, sdk);
      assert.equal(
        comfyMaskFirstTerm.job.status,
        ScenarioJobStatus.COMPLETED,
        `ComfyUI mask-first job failed: ${JSON.stringify(comfyMaskFirstTerm.job)}`,
      );
      assert.equal(comfyState.uploads.length, 6, `Expected 6 total ComfyUI /upload/image calls after mask-first run, got ${comfyState.uploads.length}`);
      assert.equal(comfyState.prompts.length, 2, `Expected 2 total ComfyUI /prompt calls after mask-first run, got ${comfyState.prompts.length}`);
      const maskFirstGraph = comfyState.prompts[1].prompt;
      const maskFirstNode10Ref = maskFirstGraph['10']?.inputs?.image;
      const maskFirstNode11Ref = maskFirstGraph['11']?.inputs?.image;
      const maskFirstNode12Ref = maskFirstGraph['12']?.inputs?.image;
      const maskFirstUploadByRef = new Map(comfyState.uploads.map((u) => [u.loadRef, u.data]));
      assert.ok(maskFirstUploadByRef.has(maskFirstNode10Ref), `Mask-first node 10 image "${maskFirstNode10Ref}" was not uploaded`);
      assert.ok(maskFirstUploadByRef.has(maskFirstNode11Ref), `Mask-first node 11 image "${maskFirstNode11Ref}" was not uploaded`);
      assert.ok(maskFirstUploadByRef.has(maskFirstNode12Ref), `Mask-first node 12 image "${maskFirstNode12Ref}" was not uploaded`);
      assert.equal(
        Buffer.compare(maskFirstUploadByRef.get(maskFirstNode10Ref), comfyRef0),
        0,
        'Mask-first ComfyUI node 10 (reference.image.0) received wrong bytes (must be comfyRef0, not mask)',
      );
      assert.equal(
        Buffer.compare(maskFirstUploadByRef.get(maskFirstNode11Ref), comfyRef1),
        0,
        'Mask-first ComfyUI node 11 (reference.image.1) received wrong bytes (must be comfyRef1)',
      );
      assert.equal(
        Buffer.compare(maskFirstUploadByRef.get(maskFirstNode12Ref), comfyMask),
        0,
        'Mask-first ComfyUI node 12 (mask.image) received wrong bytes (must be comfyMask)',
      );
      const comfyMaskFirstArts = await client.getScenarioArtifacts({ jobId: comfyMaskFirstTerm.job.jobId });
      assert.equal(comfyMaskFirstArts.artifacts.length, 1);
      const comfyMaskFirstOutBytes = await readScenarioArtifactBytes(client, comfyMaskFirstArts.artifacts[0]);
      assert.ok(isValidPNG(comfyMaskFirstOutBytes), 'ComfyUI mask-first output artifact is not a valid PNG');
      assert.equal(Buffer.compare(comfyMaskFirstOutBytes, comfyOutputPng), 0, 'ComfyUI mask-first output PNG mismatch');
      details.comfyui3SlotMaskFirstVerified = {
        node10Ref: maskFirstNode10Ref,
        node11Ref: maskFirstNode11Ref,
        node12Ref: maskFirstNode12Ref,
      };

      // 4B: Mock Ollama Server returning /api/show capabilities: ["completion", "tools", "vision", "thinking"]
      const ollamaModel = 'day0-ollama-unseen-2027:14b';
      const ollamaDigest = 'sha256:' + 'a'.repeat(64);
      const ollamaState = { showHits: 0 };
      ollamaMock = await startHTTPServer(async (req, res) => {
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'GET' && urlObj.pathname === '/api/version') {
          res.writeHead(200);
          res.end(JSON.stringify({ version: '0.12.0-mock' }));
          return;
        }
        if (req.method === 'GET' && urlObj.pathname === '/api/tags') {
          res.writeHead(200);
          res.end(JSON.stringify({
            models: [
              {
                name: ollamaModel,
                model: ollamaModel,
                modified_at: '2026-12-05T10:00:00Z',
                size: 8589934592,
                digest: ollamaDigest,
                details: { family: 'futurearch', parameter_size: '14B', quantization_level: 'Q4_K_M' },
              },
            ],
          }));
          return;
        }
        if (req.method === 'POST' && urlObj.pathname === '/api/show') {
          ollamaState.showHits += 1;
          const body = JSON.parse((await readBody(req)).toString('utf8'));
          if (body.model === ollamaModel || body.name === ollamaModel) {
            res.writeHead(200);
            res.end(JSON.stringify({
              capabilities: ['completion', 'tools', 'vision', 'thinking'],
              details: { family: 'futurearch', parameter_size: '14B', quantization_level: 'Q4_K_M' },
              model_info: {
                'general.architecture': 'futurearch',
                'futurearch.context_length': 65536,
                'futurearch.vision.embedding_length': 1152,
                'futurearch.embedding_length': 5120,
              },
            }));
            return;
          }
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'model not found' }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      const ollamaExec = await client.createExternalExecutor({
        displayName: 'North-Star Ollama Mock',
        adapterKind: ExternalExecutorAdapterKind.OLLAMA,
        locality: ExternalExecutorLocality.SAME_HOST,
        baseUrl: ollamaMock.baseUrl,
        authKind: ExternalExecutorAuthKind.NONE,
        bearerToken: '',
      });
      const ollamaExecId = ollamaExec.executor?.executorId;
      assert.ok(ollamaExecId, 'CreateExternalExecutor(Ollama) returned empty executorId');

      const discovered = await client.discoverExternalTargets({
        executorId: ollamaExecId,
        capabilityContract: 'text.generate',
        forceRefresh: true,
      });
      const ollamaDiscovered = discovered.targets.find(
        (t) => t.capabilityContract === 'text.generate'
          && (t.targetId === ollamaModel || (t.spec?.oneofKind === 'ollamaModel' && t.spec.ollamaModel.modelName === ollamaModel)),
      );
      assert.ok(ollamaDiscovered, `DiscoverExternalTargets(Ollama) did not return ${ollamaModel}: ${JSON.stringify(discovered.targets)}`);

      await upsertAppAIConfig(client, desktopAppId, [
        {
          capabilityContract: 'text.generate',
          requiredFeatures: [],
          route: {
            oneofKind: 'external',
            external: {
              executorRef: ollamaExecId,
              targetRef: ollamaDiscovered.targetId,
            },
          },
        },
      ]);

      const ollamaCfg = await client.getAppAIConfig({
        owner: { owner: { oneofKind: 'app', app: { appId: desktopAppId } } },
        configRef: '',
        includeRecords: false,
      });
      const ollamaSel = ollamaCfg.effectiveSelections.find((s) => s.capabilityContract === 'text.generate');
      assert.ok(ollamaSel, 'Missing AIConfigEffectiveSelection for Ollama text.generate');
      assert.equal(ollamaSel.verificationState, VerificationState.UNVERIFIED, `Expected Ollama selection UNVERIFIED, got ${ollamaSel.verificationState}`);
      assert.equal(ollamaSel.capabilityProfile?.detail.oneofKind, 'text', 'Expected text CapabilityProfile for Ollama');
      const ollamaText = ollamaSel.capabilityProfile.detail.text;
      assert.ok(
        ollamaText.toolUse?.supportedToolSpecKinds?.includes(ToolSpecKind.FUNCTION),
        `Ollama /api/show did not unlock tools: ${JSON.stringify(ollamaText.toolUse)}`,
      );
      assert.ok(
        Array.isArray(ollamaText.acceptedAttachmentMimes) && ollamaText.acceptedAttachmentMimes.some((m) => m.startsWith('image/')),
        `Ollama /api/show did not unlock vision image attachments: ${JSON.stringify(ollamaText.acceptedAttachmentMimes)}`,
      );
      assert.ok(ollamaState.showHits >= 1, `Expected Ollama /api/show to be called, got ${ollamaState.showHits} hits`);
      assert.ok(
        ollamaText.reasoning && (ollamaText.reasoning.supportsRequired || ollamaText.reasoning.supportsAdaptive) && ollamaText.reasoning.presentations?.includes('summary'),
        `Ollama /api/show did not unlock thinking/reasoning: ${JSON.stringify(ollamaText.reasoning)}`,
      );
      const projectedOllama = sdk.coreAI.projectCapabilityProfile(ollamaSel.capabilityProfile);
      assert.equal(projectedOllama?.contextWindowTokens, 65536, `Expected projected Ollama contextWindowTokens=65536, got ${projectedOllama?.contextWindowTokens}`);
      details.ollamaLiveUnlock = {
        model: ollamaModel,
        verificationState: 'UNVERIFIED',
        showHits: ollamaState.showHits,
        toolsUnlocked: true,
        visionMimes: ollamaText.acceptedAttachmentMimes,
        thinkingUnlocked: true,
        contextWindowTokens: projectedOllama.contextWindowTokens,
      };

      return details;
    }

    const slices = [
      { id: 'slice-1-cloud-image-3ref-diag', name: 'Slice 1: Official Connector Day-0 + 3-ref gallery + HTTP 400 diagnostic', fn: runSlice1 },
      { id: 'slice-2-cloud-text-tools-schema', name: 'Slice 2: Unlisted DIRECT streaming Tools + Reasoning + Strict JSON Schema', fn: runSlice2 },
      { id: 'slice-3-privacy-local-only', name: 'Slice 3: SpeechTranscribe local_only privacy redline', fn: runSlice3 },
      { id: 'slice-4-external-comfyui-ollama', name: 'Slice 4: External ComfyUI 3-slot D-09 + Ollama /api/show live unlock', fn: runSlice4 },
    ];

    for (const s of slices) {
      const started = Date.now();
      try {
        const detail = await s.fn();
        sliceResults.push({
          id: s.id,
          name: s.name,
          status: 'PASS',
          durationMs: Date.now() - started,
          detail,
        });
      } catch (err) {
        sliceResults.push({
          id: s.id,
          name: s.name,
          status: 'FAIL',
          durationMs: Date.now() - started,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await host.stop();
    host = null;

    const binaryShaAfter = sha256File(binaryPath);
    assert.equal(
      binaryShaAfter,
      binaryShaBefore,
      `Frozen binary hash changed during execution! before=${binaryShaBefore} after=${binaryShaAfter}`,
    );

    const anyFail = sliceResults.some((r) => r.status === 'FAIL');
    return {
      mode: 'local-mock',
      status: anyFail ? 'FAIL' : 'PASS',
      binaryPath,
      binaryShaBefore,
      binaryShaAfter,
      binaryFrozenVerified: binaryShaBefore === binaryShaAfter,
      slices: sliceResults,
    };
  } finally {
    if (host) await host.stop().catch(() => {});
    if (openaiMock) await openaiMock.close().catch(() => {});
    if (comfyMock) await comfyMock.close().catch(() => {});
    if (ollamaMock) await ollamaMock.close().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function formatSummary(report) {
  const lines = [
    `Nimi Runtime North-Star Falsification (${report.mode}): ${report.status}`,
  ];
  if (report.binaryShaBefore) {
    lines.push(`  BINARY_SHA_BEFORE: ${report.binaryShaBefore}`);
    lines.push(`  BINARY_SHA_AFTER:  ${report.binaryShaAfter}`);
    lines.push(`  FROZEN_MATCH:      ${report.binaryFrozenVerified ? 'YES' : 'NO'}`);
  }
  for (const s of report.slices) {
    const timing = typeof s.durationMs === 'number' ? ` (${s.durationMs}ms)` : '';
    lines.push(`  [${s.status}] ${s.name}${timing}`);
    if (s.reason) lines.push(`         reason: ${s.reason}`);
    if (s.error) lines.push(`         error:  ${s.error}`);
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const report = await runLocalMock(options);

  if (options.jsonOutput) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatSummary(report));
  }

  if (report.status === 'FAIL') {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`[accept-runtime-north-star] fatal: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  process.exitCode = 1;
});
