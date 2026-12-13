/**
 * Compile-time verification that EVERY portable SDK recipe accepts
 * `NimiAppRuntimeClient` (the exact type of `shell.scope.client` from
 * `@nimiplatform/app-shell`) with zero type casts and zero TS2345 errors.
 */

import type { NimiShellElement } from '@nimiplatform/app-shell';
import type { NimiAppRuntimeClient, NimiLocalAppAgentHandle } from '@nimiplatform/sdk/app';
import { answer, answerWithMetadata } from '../sdk/01-first-call.ts';
import { startCancellableStream, streamAnswer } from '../sdk/02-streaming.ts';
import {
  ensureSlotReady,
  listSlotModelOptions,
  seedTextSlotFromAccountDefault,
  useLocalTextGeneration,
  type NimiCenterShell,
} from '../sdk/03-ai-config.ts';
import { answerWithCallerTools, streamSummary, summarize } from '../sdk/04-vercel-ai-sdk.ts';
import {
  annotateEnglish,
  cancelScenarioJob,
  readEnglishAnnotation,
  recoverSubmittedJob,
  subscribeJobProgress,
} from '../sdk/05-scenario-job.ts';
import {
  deleteVoiceAsset,
  listVoiceAssets,
  submitVoiceDescription,
  waitForCreatedVoice,
} from '../sdk/07-voice-create.ts';
import {
  cancelMediaJob,
  configureLocalMedia,
  retainMediaResult,
  submitCannyImage,
  submitReferenceImageEdit,
  submitSpeechSynthesize,
  submitSpeechTranscribe,
  submitTextToImage,
  submitUpscale,
} from '../sdk/09-media-jobs.ts';
import { extractStructuredSummary, runCallerToolLoop } from '../sdk/10-tools-and-structured.ts';
import {
  classifySupportTicket,
  embedDocuments,
  rerankDocuments,
} from '../sdk/11-embeddings-rerank-decide.ts';
import {
  listAuthorizedAgents,
  readAppAssetBytes,
  readJsonDocumentOrDefault,
  removeJsonDocument,
  runRealtimeTextTurn,
  saveJsonDocument,
  sendAgentMessage,
  writeAppAsset,
} from '../sdk/12-storage-and-agents.ts';
import { onShellRevoked, readShellAccessPosture, type NimiAccessShell } from '../sdk/advanced/app-access.ts';
import { streamTurnRaw } from '../sdk/advanced/raw-stream-turn.ts';
import {
  appendSavedNote,
  deleteSavedNote,
  isSlotConfigured,
  isStorageEntryNotFound,
  loadSavedNotes,
  streamNoteSummary,
} from '../apps/hello-nimi-app/src/notes-store.ts';

export function assertPortableClientCompatibility(
  client: NimiAppRuntimeClient,
  shell: NimiShellElement,
  centerShell: NimiCenterShell,
  accessShell: NimiAccessShell,
  agentHandle: NimiLocalAppAgentHandle,
): void {
  void answer(client, 'Hello');
  void answerWithMetadata(client, 'Hello', { slotId: 'main', timeoutMs: 5_000 });
  void streamAnswer(client, 'Hello', () => {}, { slotId: 'main' });
  void startCancellableStream(client, 'Hello', () => {}, 'main');
  void streamTurnRaw(client, 'Hello', () => {});
  void ensureSlotReady(shell, 'main');
  void ensureSlotReady(centerShell, 'main');
  void isSlotConfigured(shell.getSlotState('main'));
  void isStorageEntryNotFound(new Error('probe'));
  void readShellAccessPosture(shell);
  void onShellRevoked(shell, () => {});
  void seedTextSlotFromAccountDefault(client, 'main');
  void listSlotModelOptions(client, 'text.generate');
  void useLocalTextGeneration(client, 'main');
  void summarize(client, 'A note', 'main');
  void streamSummary(client, 'A note', () => {}, { slotId: 'main' });
  void answerWithCallerTools(client, 'Check notes', async () => 'result', { slotId: 'main' });
  void annotateEnglish(client, ['Hello'], () => {});
  void recoverSubmittedJob(client, 'sub-1');
  void subscribeJobProgress(client, 'job-1', () => {});
  void readEnglishAnnotation(client, 'job-1');
  void cancelScenarioJob(client, 'job-1');
  void submitVoiceDescription(client, 'sub-voice', 'Warm', 'Hello');
  void waitForCreatedVoice(client, 'job-voice');
  void listVoiceAssets(client);
  void deleteVoiceAsset(client, 'voice-1');
  void configureLocalMedia(client, 'image.generate', 'main');
  void submitTextToImage(client, 'sub-img', 'A lighthouse');
  void submitSpeechSynthesize(client, 'sub-tts', 'Hello world');
  void submitSpeechTranscribe(client, 'sub-stt', new Uint8Array([1]), 'audio/wav');
  void submitUpscale(client, 'sub-up', { type: 'image-upscale', mimeType: 'image/png', bytes: new Uint8Array([1]), scale: 2 });
  void submitCannyImage(client, 'sub-canny', new Uint8Array([1]), 'A mug');
  void submitReferenceImageEdit(client, 'sub-ref', new Uint8Array([1]), 'Warm light');
  void retainMediaResult(client, 'job-media', 'out/result.png');
  void cancelMediaJob(client, 'job-media');
  void extractStructuredSummary(client, 'Note text');
  void runCallerToolLoop(client, 'Prompt', [], {});
  void embedDocuments(client, ['a', 'b']);
  void rerankDocuments(client, 'query', ['doc1', 'doc2']);
  void classifySupportTicket(client, 'App crashed');
  void saveJsonDocument(client, 'notes/saved.json', []);
  void readJsonDocumentOrDefault(client, 'notes/saved.json', []);
  void removeJsonDocument(client, 'notes/saved.json');
  void writeAppAsset(client, 'assets/pic.png', new Uint8Array([1]), 'image/png');
  void readAppAssetBytes(client, 'assets/pic.png');
  void listAuthorizedAgents(client);
  void sendAgentMessage(client, agentHandle, 'Hi', () => {});
  void runRealtimeTextTurn(client, 'Hi', () => {}, { onFinalText: () => {} });
  void readShellAccessPosture(accessShell);
  void onShellRevoked(accessShell, () => {});
  void streamNoteSummary(client, 'Note', () => {});
  void loadSavedNotes(client);
  void appendSavedNote(client, 'Note', 'Summary', new AbortController().signal);
  void deleteSavedNote(client, 'id-1', new AbortController().signal);
}
