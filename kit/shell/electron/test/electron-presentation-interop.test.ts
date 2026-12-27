// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client, credentials } from '@grpc/grpc-js';
import { expect, it, vi } from 'vitest';
import { createAgentCenterShellHostMechanics } from '../../../features/agent-center/src/shell-appearance-adapter.js';
import { createAgentCenterShellBridge } from '../../renderer/src/bridge/agent-center.js';
import { commitNimiLocalAppAgentPresentation, readNimiLocalAppAgentPresentationAsset } from '../../renderer/src/bridge/local-app-agent-activity.js';
import { NIMI_STANDARD_SHELL_COMMANDS } from '@nimiplatform/kit/shell/capabilities';
import { importAvatarAsset } from '../src/main/agent-center-avatar.js';
import { dispatchElectronLocalAppCommand } from '../src/main/local-app-commands.js';
import type { NimiElectronDesktopControlHost } from '../src/main/desktop-control-host.js';
import { createNimiElectronFormalAppLocalHost } from '../src/main/formal-app-local-host.js';
import type { RuntimeGrpcBridgeStreamHandlers } from '../src/main/types.js';
import { CommitLocalAppAgentPresentationRequest } from '../../../../sdks/typescript/core-generated/runtime-protobuf/runtime/v1/agent_configure.js';

// The runner starts an isolated Runtime and gives this Main-process host a loopback gRPC carrier.
it.skipIf(!process.env.NIMI_TEST_PRESENTATION_ADDRESS)('round-trips large presentation streams through the formal Desktop host', async () => {
  const client = new Client(process.env.NIMI_TEST_PRESENTATION_ADDRESS!, credentials.createInsecure());
  const agentHandle = process.env.NIMI_TEST_PRESENTATION_HANDLE!;
  let revision = 0;
  try {
    const reviewed = process.env.NIMI_TEST_PRESENTATION_SPEECH_REVISION!;
    const presetVoiceTarget = { provider: 'dashscope', wireDialect: 'dashscope.tts', modelId: 'speech-a' };
    for (const mib of [12, 40]) {
      const selectedPath = path.join(process.env.NIMI_TEST_PRESENTATION_DIR!, String(mib) + '.vrm');
      const content = await readFile(selectedPath);
      const sha256 = createHash('sha256').update(content).digest('hex');
      const counts: number[] = [];
      const clientStream: NimiElectronDesktopControlHost['accountProductClientStream'] = ({ methodId, requestFrames }) => {
        counts.push(requestFrames.length);
        return new Promise((resolve, reject) => {
          const call = client.makeClientStreamRequest(methodId, Buffer.from, bytes => bytes,
            (err, response) => err ? reject(err) : resolve(response!));
          requestFrames.forEach((bytes, index) => {
            const { payload } = CommitLocalAppAgentPresentationRequest.fromBinary(bytes);
            expect(payload.oneofKind).toBe(index === 0 ? 'metadata' : 'chunk');
            if (payload.oneofKind === 'chunk') expect(payload.chunk.data.length).toBeLessThanOrEqual(1024 * 1024);
            call.write(bytes);
          });
          call.end();
        });
      };
      const serverStream: NimiElectronDesktopControlHost['accountProductServerStream'] = ({ methodId, requestBytes }) => {
        const call = client.makeServerStreamRequest(methodId, Buffer.from, bytes => bytes, requestBytes);
        return {
          closed: new Promise<void>(resolve => call.on('status', () => resolve())),
          cancel: () => call.cancel(),
          start({ onData, onError, onEnd }: RuntimeGrpcBridgeStreamHandlers) {
            call.on('data', onData).on('error', onError).on('end', onEnd);
          },
        };
      };
      const control = { accountProductClientStream: clientStream, accountProductServerStream: serverStream };
      const host = createNimiElectronFormalAppLocalHost({ appId: 'nimi.desktop',
        control: control as NimiElectronDesktopControlHost });
      // Replace only the native file dialog and IPC delivery. Both commands run their real handlers.
      vi.stubGlobal('__NIMI_ELECTRON_TEST__', { invoke(command: string, args: { payload: Record<string, unknown> }) {
        if (command === NIMI_STANDARD_SHELL_COMMANDS['agent-center.avatarAssetImport']) {
          return importAvatarAsset({ openFileDialog: () => ({ canceled: false, paths: [selectedPath] }) }, args.payload, command);
        }
        return dispatchElectronLocalAppCommand({ host, command, payload: args.payload });
      } });
      const selection = await createAgentCenterShellHostMechanics(createAgentCenterShellBridge()).selectAvatar!('vrm');
      const updated = await commitNimiLocalAppAgentPresentation({ agentHandle, expectedPresentationRevision: String(revision++), ...selection });
      const assetRef = (updated.profile as { avatarAssetRef: string }).avatarAssetRef;
      const read = await readNimiLocalAppAgentPresentationAsset({ agentHandle, assetRef });
      expect(read.sha256).toBe(sha256);
      expect(Buffer.from(read.content as Uint8Array).equals(content)).toBe(true);
      await writeFile(path.join(process.env.NIMI_TEST_PRESENTATION_DIR!, String(mib) + '-committed.vrm'), read.content as Uint8Array);
      const configured = await commitNimiLocalAppAgentPresentation({ agentHandle, expectedPresentationRevision: String(revision++),
        intent: mib === 12
          ? { avatarAutoplay: true, defaultVoiceReference: 'preset_voice_id:harbor', expectedPresetConfigRevision: reviewed }
          : { avatarAutoplay: true }, importedAssets: [] });
      expect(configured.presentationRevision).toBe(String(revision));
      expect(configured.profile).toMatchObject({ avatarAutoplay: true, defaultVoiceReference: 'preset_voice_id:harbor', presetVoiceTarget });
      expect(counts).toEqual([mib + 1, 1]);
    }
  } finally {
    vi.unstubAllGlobals();
    client.close();
  }
}, 60_000);
