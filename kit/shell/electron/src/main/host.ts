import { createDefaultRuntimeGrpcBridgeClient } from './grpc-client.js';
import { createElectronLocalAppStreamLifecycle } from './local-app-stream-lifecycle.js';
import {
  createNimiElectronDesktopControlHost,
} from './desktop-control-host.js';
import { createNimiElectronDesktopAccountHost, isElectronDesktopAccountCommand } from './desktop-account-host.js';
import {
  NIMI_STANDARD_SHELL_CAPABILITIES,
  NIMI_STANDARD_SHELL_CAPABILITY_SETS,
  NIMI_STANDARD_SHELL_COMMANDS,
  NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID,
} from '@nimiplatform/kit/shell/capabilities';
import { dispatchElectronAgentCenterCommand, isElectronAgentCenterCommand } from './agent-center.js';
import { resolveElectronAiProfile } from './ai-profile.js';
import { assertElectronHostCommandPolicyAllowed } from './command-policy.js';
import {
  createElectronStandardStorageDocumentOrder,
  readElectronStandardStorageJson,
  removeElectronStandardStorageJson,
  resolveElectronStandardDataPath,
  writeElectronStandardStorageJson,
} from './data-storage.js';
import { resolveElectronDiagnosticsRendererEntryProbe, resolveElectronRendererOrigin } from './diagnostics.js';
import {
  createNimiElectronDeveloperModeHost,
  isElectronDeveloperModeCommand,
} from './developer-mode-host.js';
import {
  assertAllowedElectronRendererOrigin,
  assertAllowedElectronRendererUrl,
  createElectronCapabilityNotInHostSetError,
  createElectronCapabilityPolicyRequiredError,
  createElectronCapabilitySetUnknownError,
  createElectronCapabilityUnavailableError,
  createElectronExternalDaemonRequiredError,
  createElectronRuntimeEndpointUnavailableError,
  isAllowedElectronRendererOrigin,
  isAllowedElectronRendererUrl,
  normalizeElectronShellAppId,
  toSerializedElectronShellError,
} from './errors.js';
import { writeElectronShellArtifact } from './artifacts.js';
import {
  dispatchElectronLocalAppCommand,
  isElectronLocalAppCommand,
  isElectronLocalAppCancel,
  isElectronLocalAppPullWait,
  isElectronLocalAppScenarioExecute,
} from './local-app-commands.js';
import {
  dispatchElectronLocalAppAssetMediaCommand,
  isElectronLocalAppAssetMediaCommand,
} from './app-asset-protocol.js';
import { bindElectronStandardDataRootRuntimeResolver } from './data-root-binding.js';
import { openElectronDesktopIntent } from './desktop-open.js';
import {
  createNimiElectronFormalAppLocalHostOwner,
} from './formal-app-local-host.js';
import { saveElectronShellExportFile } from './export.js';
import { openElectronShellFileDialog } from './file-dialog.js';
import { revealElectronShellFile } from './file-reveal.js';
import { dispatchElectronFloatingWindowCommand, isElectronFloatingWindowCommand } from './floating-window.js';
import { resolveElectronStandardLocalAssetUrl } from './local-assets.js';
import { createElectronOauthCallbackHost, openElectronExternalUrl } from './oauth.js';
import { resolveElectronPlatformProjection } from './platform-projection.js';
import { readElectronHostLocale } from './host-locale.js';
import { confirmElectronShellDialog, focusElectronMainWindow, startElectronWindowDrag } from './shell-ui.js';
import { asRecord, normalizeRequiredToken, normalizeText, standardNestedPayload } from './paths.js';
import {
  createElectronRuntimeBridgeCommandNames,
  createElectronRuntimeBridgeEventName,
  electronRuntimeCommandPayload,
  closeElectronRuntimeStream,
  getElectronStandardShellCapabilityIds,
  invokeElectronRuntimeUnary,
  openElectronRuntimeStream,
  parseElectronRuntimeStreamOpenRequest,
  parseElectronRuntimeUnaryCancelRequest,
  parseElectronRuntimeUnaryRequest,
  probeElectronRuntimeStatus,
  resolveElectronRuntimeDefaults,
} from './runtime.js';
import { isElectronExternallyManagedRuntimeCommand } from './runtime-lifecycle.js';
import { createNimiElectronRuntimeLifecycleHost } from './runtime-lifecycle-host.js';
import { NimiElectronShellHostError } from './types.js';
import type {
  NimiElectronHostCommandKind,
  NimiElectronIpcMainInvokeEvent,
  RegisterNimiElectronRuntimeBridgeInput,
  RegisteredNimiElectronRuntimeBridge,
  RuntimeGrpcBridgeClient,
  RuntimeGrpcBridgeStream,
} from './types.js';

export * from './types.js';
export {
  assertAllowedElectronRendererOrigin,
  assertAllowedElectronRendererUrl,
  createElectronCapabilityUnavailableError,
  createElectronExternalDaemonRequiredError,
  createElectronRuntimeBridgeCommandNames,
  createElectronRuntimeBridgeEventName,
  createElectronRuntimeEndpointUnavailableError,
  getElectronStandardShellCapabilityIds,
  isAllowedElectronRendererOrigin,
  isAllowedElectronRendererUrl,
  normalizeElectronShellAppId,
};

const STANDARD_SHELL_COMMAND_SET: ReadonlySet<string> = new Set(
  NIMI_STANDARD_SHELL_CAPABILITIES.flatMap((capability) => capability.operations.map((operation) => operation.command)),
);

const LOCAL_APP_EXPLICITLY_FORBIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  'nimi.shell.auth.sessionLoad',
  'nimi.shell.auth.sessionSave',
  'nimi.shell.auth.sessionClear',
  'nimi.shell.desktopPrivate.productControl',
  'nimi.shell.electron.rawIpc',
  'nimi.shell.node.rawFs',
]);

type ResolvedElectronStandardShellCapabilitySet = {
  readonly allowAllStandardShellCommands: boolean;
  readonly capabilitySetRef: string;
  readonly allowedCommands: ReadonlySet<string>;
};

type ResolvedElectronRendererProfile = {
  readonly appId: string;
  readonly desktopSenderAuthorized: boolean;
  readonly capabilitySet: ResolvedElectronStandardShellCapabilitySet | undefined;
  readonly standardShellHost: RegisterNimiElectronRuntimeBridgeInput['standardShellHost'];
  readonly commandPolicy: RegisterNimiElectronRuntimeBridgeInput['commandPolicy'];
  readonly commandHandlers: RegisterNimiElectronRuntimeBridgeInput['commandHandlers'];
  readonly streams: Map<string, RuntimeGrpcBridgeStream>;
  readonly unaries: Map<string, ActiveRuntimeUnary>;
};

type ActiveRuntimeUnary = {
  readonly controller: AbortController;
  readonly completion: Promise<void>;
};

function isStandardShellCommand(command: string): boolean {
  return STANDARD_SHELL_COMMAND_SET.has(command);
}

function classifyElectronHostCommand(
  command: string,
  hasCommandHandler: boolean,
): NimiElectronHostCommandKind {
  if (isStandardShellCommand(command) || isElectronLocalAppCommand(command)) {
    return 'standard';
  }
  if (hasCommandHandler
    || isElectronDesktopAccountCommand(command)
    || isElectronDeveloperModeCommand(command)) {
    return 'app-domain';
  }
  return 'unknown';
}

const STANDARD_STORAGE_JSON_COMMANDS: ReadonlySet<string> = new Set([
  NIMI_STANDARD_SHELL_COMMANDS['storage.readJson'],
  NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson'],
  NIMI_STANDARD_SHELL_COMMANDS['storage.removeJson'],
]);

export function registerNimiElectronRuntimeBridge(
  input: RegisterNimiElectronRuntimeBridgeInput,
): RegisteredNimiElectronRuntimeBridge {
  const appId = normalizeElectronShellAppId(input.appId);
  const runtimeEndpoint = normalizeRequiredToken(input.runtimeEndpoint, 'runtimeEndpoint');
  const allowedOrigins = input.allowedOrigins.map((origin) => normalizeText(origin)).filter(Boolean);
  const allowedRendererUrls = input.allowedRendererUrls?.map((url) => normalizeText(url)).filter(Boolean) ?? [];
  if (allowedOrigins.length === 0) {
    throw new NimiElectronShellHostError({
      code: 'host-internal-error',
      message: 'Electron shell host requires at least one allowed renderer origin',
      reasonCode: 'electron-renderer-origin-allowlist-required',
      actionHint: 'provide_renderer_origin_allowlist',
    });
  }
  const commandNames = createElectronRuntimeBridgeCommandNames(input.commandNamespace);
  const storageDocumentOrder = createElectronStandardStorageDocumentOrder();
  const eventNamespace = normalizeText(input.eventNamespace) || 'nimi.shell.runtime';
  const invokeChannel = normalizeText(input.invokeChannel) || 'nimi:runtime:invoke';
  const eventChannelPrefix = normalizeText(input.eventChannelPrefix) || 'nimi:runtime:event:';
  const desktopControlHost = appId === 'nimi.desktop'
    ? createNimiElectronDesktopControlHost()
    : undefined;
  const createDesktopFormalOwner = () => desktopControlHost && input.standardShellHost
    ? createNimiElectronFormalAppLocalHostOwner({
        appId: 'nimi.desktop', control: desktopControlHost,
        revealInOs: input.standardShellHost.revealInOs,
        activityLaunch: input.standardShellHost.appActivitySourceLaunch,
        onSessionInvalidated: input.onDesktopFormalSessionInvalidated,
      })
    : undefined;
  let desktopFormalHostOwner = createDesktopFormalOwner();
  const standardShellHost = desktopFormalHostOwner && input.standardShellHost
    ? {
        ...input.standardShellHost,
        get localAppHost() { return desktopFormalHostOwner!.host; },
      }
    : input.standardShellHost;
  const oauthCallbacks = createElectronOauthCallbackHost();
  let formalOwnersStopped = false;
  let unregistered = false;
  const disposeFormalAppResources = async (mode?: 'process-exit'): Promise<void> => {
    formalOwnersStopped = true;
    await desktopFormalHostOwner?.shutdown(mode);
  };
  const capabilitySet = resolveElectronStandardShellCapabilitySet(standardShellHost);
  const createGrpcClient = input.createGrpcClient ?? createDefaultRuntimeGrpcBridgeClient;
  const desktopAccountHost = appId === 'nimi.desktop'
    ? createNimiElectronDesktopAccountHost()
    : undefined;
  const runtimeLifecycleHost = appId === 'nimi.desktop'
    ? input.desktopHost?.runtimeLifecycle ?? createNimiElectronRuntimeLifecycleHost(
        runtimeEndpoint,
        input.runtimeLifecycleProfile ?? 'fixed',
      )
    : undefined;
  const developerModeHost = appId === 'nimi.desktop'
    ? createNimiElectronDeveloperModeHost()
    : undefined;
  let clientPromise: Promise<RuntimeGrpcBridgeClient> | undefined;
  const ensureClient = () => {
    clientPromise ??= Promise.resolve(createGrpcClient(runtimeEndpoint));
    return clientPromise;
  };
  if (standardShellHost?.standardDataRootBinding?.source === 'runtime-get-app-storage') {
    bindElectronStandardDataRootRuntimeResolver(standardShellHost, {
      appId,
      runtimeEndpoint,
      ensureClient,
      trustedRuntimeMetadataProvider: input.trustedRuntimeMetadataProvider,
    });
  }
  const desktopStreams = new Map<string, RuntimeGrpcBridgeStream>();
  const rendererStreams = createElectronLocalAppStreamLifecycle();
  const desktopUnaries = new Map<string, ActiveRuntimeUnary>();
  const cancelRuntimeUnaries = (unaries: Map<string, ActiveRuntimeUnary>, message: string) => {
    for (const record of unaries.values()) {
      if (!record.controller.signal.aborted) {
        record.controller.abort(new DOMException(message, 'AbortError'));
      }
    }
  };
  // @nimi-authority: rule.nimi.desktop.shell-runtime.r011
  const unsubscribeDesktopInvalidation = input.desktopHost?.subscribeSenderInvalidation(async () => {
    oauthCallbacks.close();
    input.standardShellHost?.chromeHost?.invalidateAll();
    for (const stream of desktopStreams.values()) stream.cancel();
    desktopStreams.clear();
    cancelRuntimeUnaries(desktopUnaries, 'Desktop renderer was invalidated during Runtime unary');
    desktopAccountHost?.closeRendererStreams();
    await desktopFormalHostOwner?.invalidateResources();
  });
  const resolveRendererProfile = (event: NimiElectronIpcMainInvokeEvent): ResolvedElectronRendererProfile => {
    const rendererUrl = normalizeText(event.senderFrame?.url);
    assertAllowedElectronRendererUrl({ url: rendererUrl, allowedUrls: allowedRendererUrls });
    return {
      appId,
      desktopSenderAuthorized: input.desktopHost?.authorizeSender(event) === true,
      capabilitySet,
      standardShellHost,
      commandPolicy: input.commandPolicy,
      commandHandlers: input.commandHandlers,
      streams: desktopStreams,
      unaries: desktopUnaries,
    };
  };

  const handleInvoke = async (event: NimiElectronIpcMainInvokeEvent, message: unknown): Promise<unknown> => {
    assertAllowedElectronRendererOrigin({
      origin: resolveElectronRendererOrigin(event),
      allowedOrigins,
    });
    const rendererProfile = resolveRendererProfile(event);
    const effectiveAppId = rendererProfile.appId;
    const effectiveStandardShellHost = rendererProfile.standardShellHost;
    const envelope = asRecord(message, 'Electron Runtime bridge message must be an object');
    const command = normalizeRequiredToken(envelope.command, 'command');
    const payload = asRecord(envelope.payload ?? {}, 'Electron Runtime bridge command ' + command + ' payload must be an object');
    const streamOpening = rendererProfile.standardShellHost?.localAppHost
      ? rendererStreams.capture(event.sender, command, payload.payload) : undefined;
    const commandHandler = rendererProfile.commandHandlers?.[command];
    const commandKind = classifyElectronHostCommand(command, Boolean(commandHandler));
    // Let the existing Host availability policy distinguish setup/repair RPCs
    // from normal product work without exposing request bytes or credentials.
    let runtimeMethodId: string | undefined;
    let realmMethodId: string | undefined;
    let runtimeCancellation: true | undefined;
    if (rendererProfile.commandPolicy && (command === commandNames.unary || command === commandNames.stream_open)) {
      const runtimePayload = electronRuntimeCommandPayload(payload, command);
      if (command === commandNames.unary && runtimePayload.cancel === true) {
        parseElectronRuntimeUnaryCancelRequest(runtimePayload);
        runtimeCancellation = true;
      } else {
        runtimeMethodId = (command === commandNames.unary
          ? parseElectronRuntimeUnaryRequest(runtimePayload)
          : parseElectronRuntimeStreamOpenRequest(runtimePayload)).methodId;
      }
    } else if (rendererProfile.commandPolicy && command === 'runtime_account_invoke_realm_unary') {
      realmMethodId = normalizeRequiredToken(asRecord(payload.payload, 'Realm request must be an object').methodId, 'methodId');
    }
    const authorize = async () => {
      await assertElectronHostCommandPolicyAllowed(rendererProfile.commandPolicy, {
        command, commandKind, appId: effectiveAppId,
        ...(runtimeMethodId ? { runtimeMethodId } : {}),
        ...(realmMethodId ? { realmMethodId } : {}),
        ...(runtimeCancellation ? { runtimeCancellation } : {}),
      });
      assertElectronStandardShellCommandAllowed(command, commandKind, rendererProfile.capabilitySet, effectiveAppId, Boolean(effectiveStandardShellHost));
    };
    if (command === NIMI_STANDARD_SHELL_COMMANDS['oauth.listenForCode']) {
      return oauthCallbacks.invoke(event.sender, payload, command, authorize);
    }
    await authorize();
    if (command === commandNames.unary) {
      const runtimePayload = electronRuntimeCommandPayload(payload, command);
      if (runtimePayload.cancel === true) {
        const cancellation = parseElectronRuntimeUnaryCancelRequest(runtimePayload);
        const active = rendererProfile.unaries.get(cancellation.requestId);
        if (active && !active.controller.signal.aborted) {
          active.controller.abort(new DOMException('Runtime unary was canceled by its renderer owner', 'AbortError'));
        }
        if (active) await active.completion;
        return { canceled: Boolean(active) };
      }
      const request = parseElectronRuntimeUnaryRequest(runtimePayload);
      const requestId = request.requestId ?? createElectronHostUnaryRequestId();
      if (rendererProfile.unaries.has(requestId)) {
        throw duplicateElectronRuntimeUnaryRequest(requestId);
      }
      const controller = new AbortController();
      const operation = (async () => invokeElectronRuntimeUnary({
        client: desktopControlHost ? undefined : await ensureClient(),
        payload: runtimePayload,
        appId: effectiveAppId,
        event,
        runtimeEndpoint,
        command,
        trustedRuntimeMetadataProvider: input.trustedRuntimeMetadataProvider,
        desktopControlHost,
        desktopSenderAuthorized: rendererProfile.desktopSenderAuthorized,
        requestId,
        signal: controller.signal,
      }))();
      const completion = operation.then(() => undefined, () => undefined).finally(() => {
        if (rendererProfile.unaries.get(requestId)?.controller === controller) {
          rendererProfile.unaries.delete(requestId);
        }
      });
      rendererProfile.unaries.set(requestId, { controller, completion });
      return operation;
    }
    if (command === commandNames.stream_open) {
      const runtimePayload = electronRuntimeCommandPayload(payload, command);
      parseElectronRuntimeStreamOpenRequest(runtimePayload);
      return openElectronRuntimeStream({
        client: desktopControlHost ? undefined : await ensureClient(),
        payload: runtimePayload,
        appId: effectiveAppId,
        runtimeEndpoint,
        command,
        event,
        eventNamespace,
        eventChannelPrefix,
        streams: rendererProfile.streams,
        trustedRuntimeMetadataProvider: input.trustedRuntimeMetadataProvider,
        desktopProtectedOnly: Boolean(desktopControlHost),
        desktopControlHost,
        desktopSenderAuthorized: rendererProfile.desktopSenderAuthorized,
      });
    }
    if (command === commandNames.stream_close) {
      return closeElectronRuntimeStream(electronRuntimeCommandPayload(payload, command), rendererProfile.streams);
    }
    if (command === commandNames.status) {
      if (runtimeLifecycleHost) {
        return runtimeLifecycleHost.invoke(command, commandNames);
      }
      try {
        return await probeElectronRuntimeStatus({ client: await ensureClient(), appId: effectiveAppId, runtimeEndpoint, command });
      } catch (error) {
        if (error instanceof NimiElectronShellHostError) {
          throw error;
        }
        throw createElectronRuntimeEndpointUnavailableError(command, runtimeEndpoint, error);
      }
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['runtime-defaults.get']) {
      return resolveElectronRuntimeDefaults(input.runtimeDeploymentProfile);
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['diagnostics.rendererEntryProbe']) return resolveElectronDiagnosticsRendererEntryProbe({ event, payload, appId: effectiveAppId });
    if (isElectronExternallyManagedRuntimeCommand(command, commandNames)) {
      if (runtimeLifecycleHost) {
        return runtimeLifecycleHost.invoke(command, commandNames);
      }
      throw createElectronExternalDaemonRequiredError(command);
    }
    const standardPayload = standardNestedPayload(payload, command);
    // Reads and writes of one storage document keep their arrival order, on
    // the Local-App Runtime path and the Host file path alike.
    const inDocumentOrder = STANDARD_STORAGE_JSON_COMMANDS.has(command)
      ? <T>(operation: () => Promise<T>) => storageDocumentOrder(effectiveAppId, standardPayload, command, operation)
      : <T>(operation: () => Promise<T>) => operation();
    const runDataRootOperation = <T>(operation: () => Promise<T>): Promise<T> => (
      effectiveStandardShellHost?.runDataRootOperation
        ? effectiveStandardShellHost.runDataRootOperation(operation)
        : operation()
    );
    if (isElectronLocalAppAssetMediaCommand(command)) {
      return runDataRootOperation(() => dispatchElectronLocalAppAssetMediaCommand({
        host: effectiveStandardShellHost?.localAppAssetMediaHost,
        command,
        payload: standardPayload,
        event,
      }));
    }
    if (effectiveStandardShellHost?.localAppHost && isElectronLocalAppCommand(command)) {
      const localHost = effectiveStandardShellHost.localAppHost;
      // A renderer pull waits for the next Runtime change. Like the Host-side
      // pumps of other subscriptions it stays outside the data-root gate; a
      // data-root change ends it through resource invalidation.
      // A synchronous Scenario call registers its cancel handle before it
      // enters the gate, so its cancel never waits behind the call itself.
      // @nimi-authority: rule.nimi.platform.core-protocol.p-actv-005
      // Activity Open waits for a source launched under its own data-root
      // admission. Holding this gate while waiting would deadlock that launch
      // behind a queued exclusive operation. Runtime/session invalidation
      // already ends the pending Open when the data root changes.
      // Cancels and closes end admitted work and never wait on the gate.
      const scenarioExecute = isElectronLocalAppScenarioExecute(command);
      const gate = isElectronLocalAppPullWait(command, standardPayload)
        || isElectronLocalAppCancel(command, standardPayload) || scenarioExecute
        || command === NIMI_STANDARD_SHELL_COMMANDS['local-app.activityOpen']
        || (command === NIMI_STANDARD_SHELL_COMMANDS['local-app.displayRequest'] && standardPayload.action === 'confirm')
        ? <T>(operation: () => Promise<T>) => operation()
        : runDataRootOperation;
      return gate(() => inDocumentOrder(async () => {
        const result = await rendererStreams.run(streamOpening, localHost, command, standardPayload, () => dispatchElectronLocalAppCommand({
          host: localHost,
          allowRendererStorageJson: effectiveStandardShellHost.allowRendererStorageJson,
          payload: standardPayload,
          command,
          sendEvent: event.sender?.send
            ? (eventName, eventPayload) => event.sender?.send?.(`${eventChannelPrefix}${eventName}`, eventPayload)
            : undefined,
          ...(event.sender ? { sender: event.sender as object } : {}),
          ...(scenarioExecute ? { operationGate: runDataRootOperation } : {}),
        }));
        const mediaHost = effectiveStandardShellHost.localAppAssetMediaHost;
        if (mediaHost) {
          if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetRemove']) mediaHost.invalidatePath(String(standardPayload.relativePath));
          if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetMove']) {
            mediaHost.invalidatePath(String(standardPayload.fromRelativePath));
            mediaHost.invalidatePath(String(standardPayload.toRelativePath));
          }
          if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetAdopt']) mediaHost.invalidatePath(String(standardPayload.relativePath));
          if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.assetWriteCommit'] && result && typeof result === 'object') {
            mediaHost.invalidatePath(String((result as Record<string, unknown>).relativePath));
          }
        }
        return result;
      }));
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['data.pathResolve']) return runDataRootOperation(() => resolveElectronStandardDataPath(effectiveStandardShellHost, standardPayload, command));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.readJson']) return runDataRootOperation(() => inDocumentOrder(() => readElectronStandardStorageJson(effectiveStandardShellHost, standardPayload, command)));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.writeJson']) return runDataRootOperation(() => inDocumentOrder(() => writeElectronStandardStorageJson(effectiveStandardShellHost, standardPayload, command)));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['storage.removeJson']) return runDataRootOperation(() => inDocumentOrder(() => removeElectronStandardStorageJson(effectiveStandardShellHost, standardPayload, command)));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['oauth.openExternalUrl']) return openElectronExternalUrl(effectiveStandardShellHost, standardPayload, command);
    if (command === NIMI_STANDARD_SHELL_COMMANDS['desktop-open.openIntent']) return openElectronDesktopIntent({ host: effectiveStandardShellHost, payload: standardPayload, command, appId: effectiveAppId });
    if (command === NIMI_STANDARD_SHELL_COMMANDS['shell-ui.confirmDialog']) {
      return confirmElectronShellDialog({ host: effectiveStandardShellHost, payload: standardPayload, command, event, appId: effectiveAppId, runtimeEndpoint });
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['shell-ui.startWindowDrag']) {
      return startElectronWindowDrag({ host: effectiveStandardShellHost, command, event, appId: effectiveAppId, runtimeEndpoint });
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['shell-ui.focusMainWindow']) {
      return focusElectronMainWindow({ host: effectiveStandardShellHost, command, event, appId: effectiveAppId, runtimeEndpoint });
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['shell-ui.hostLocaleGet']) {
      return readElectronHostLocale({ host: effectiveStandardShellHost, payload: standardPayload, command });
    }
    const chromeOperation = (['chromeBind', 'chromeStateSet', 'chromeCommand', 'chromeUnbind'] as const)
      .find(operation => command === NIMI_STANDARD_SHELL_COMMANDS[`shell-ui.${operation}`]);
    if (chromeOperation) {
      const chromeHost = effectiveStandardShellHost?.chromeHost;
      if (!chromeHost || !event.sender?.send) throw createElectronCapabilityUnavailableError(command);
      return chromeHost.invoke(chromeOperation, standardPayload, event,
        (eventName, eventPayload) => event.sender!.send!(`${eventChannelPrefix}${eventName}`, eventPayload));
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['local-assets.resolveUrl']) return runDataRootOperation(() => resolveElectronStandardLocalAssetUrl(effectiveStandardShellHost, standardPayload, command));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['file-dialog.open']) return openElectronShellFileDialog(effectiveStandardShellHost, standardPayload, command);
    if (command === NIMI_STANDARD_SHELL_COMMANDS['file-reveal.reveal']) return runDataRootOperation(() => revealElectronShellFile(effectiveStandardShellHost, standardPayload, command));
    if (command === NIMI_STANDARD_SHELL_COMMANDS['export.saveFile']) return saveElectronShellExportFile(effectiveStandardShellHost, standardPayload, command);
    if (command === NIMI_STANDARD_SHELL_COMMANDS['artifacts.write']) return runDataRootOperation(() => writeElectronShellArtifact(effectiveStandardShellHost, standardPayload, command));
    if (isElectronLocalAppCommand(command)) {
      return dispatchElectronLocalAppCommand({
        host: effectiveStandardShellHost?.localAppHost,
        payload: standardPayload,
        command,
        sendEvent: event.sender?.send
          ? (eventName, eventPayload) => event.sender?.send?.(`${eventChannelPrefix}${eventName}`, eventPayload)
          : undefined,
        ...(event.sender ? { sender: event.sender as object } : {}),
      });
    }
    if (isElectronAgentCenterCommand(command)) {
      return dispatchElectronAgentCenterCommand({
        appId: effectiveAppId,
        event,
        host: effectiveStandardShellHost,
        payload: standardPayload,
        command,
        runtimeEndpoint,
      });
    }
    if (isElectronFloatingWindowCommand(command)) {
      return dispatchElectronFloatingWindowCommand({ host: effectiveStandardShellHost, payload: standardPayload, command, event, appId: effectiveAppId, runtimeEndpoint });
    }
    if (command === NIMI_STANDARD_SHELL_COMMANDS['ai-profile.get']) return resolveElectronAiProfile(standardPayload, command);
    if (command === NIMI_STANDARD_SHELL_COMMANDS['platform-projection.get']) return resolveElectronPlatformProjection(standardPayload, command);
    if (desktopAccountHost && isElectronDesktopAccountCommand(command)) {
      return desktopAccountHost.invoke(command, payload, {
        eventChannelPrefix,
        sender: event.sender,
      });
    }
    if (developerModeHost && isElectronDeveloperModeCommand(command)) {
      return developerModeHost.invoke(command, payload);
    }
    if (commandHandler) {
      return await commandHandler({
        command,
        payload,
        event,
        appId: effectiveAppId,
        runtimeEndpoint,
        sendEvent: event.sender?.send
          ? (eventName, eventPayload) => event.sender?.send?.(`${eventChannelPrefix}${eventName}`, eventPayload)
          : undefined,
      });
    }
    if (isStandardShellCommand(command)) throw createElectronCapabilityUnavailableError(command);
    if (
      rendererProfile.capabilitySet?.capabilitySetRef === NIMI_LOCAL_APP_STANDARD_SHELL_CAPABILITY_SET_ID
      && (
        LOCAL_APP_EXPLICITLY_FORBIDDEN_COMMANDS.has(command)
        || String(command).startsWith('nimi.shell.localApp.')
      )
    ) {
      throw createElectronCapabilityNotInHostSetError(command, rendererProfile.capabilitySet.capabilitySetRef);
    }
    throw new NimiElectronShellHostError({
      code: 'invalid-payload',
      message: 'Unsupported Electron Runtime bridge command: ' + command,
      reasonCode: 'unsupported-electron-shell-command',
      actionHint: 'use_registered_runtime_bridge_command',
      details: { command },
    });
  };

  input.ipcMain.handle(invokeChannel, async (event, message) => {
    try {
      return { ok: true, value: await handleInvoke(event, message) };
    } catch (error) {
      return {
        ok: false,
        error: toSerializedElectronShellError(error, input.runtimeLifecycleProfile),
      };
    }
  });

  return {
    invokeChannel,
    ...(desktopAccountHost ? {
      readDesktopAccountSessionStatus: () => desktopAccountHost.readSessionStatus(),
      subscribeDesktopAccountSessionProjection: (listener: Parameters<typeof desktopAccountHost.subscribeSessionProjection>[0]) => (
        desktopAccountHost.subscribeSessionProjection(listener)
      ),
    } : {}),
    ...(desktopControlHost && desktopFormalHostOwner
      ? {
          captureDesktopFormalScope: () => desktopFormalHostOwner!.captureScope(),
          resolveDesktopAgentReference: (request: Readonly<{ localAgentRef: string }>) => (
            desktopFormalHostOwner!.resolveDesktopAgentReference(request)
          ),
          openPartnerConversation: desktopFormalHostOwner.openPartnerConversation,
          resolveAppActivityOpenLaunch: (openRequestId: string) => (
            desktopFormalHostOwner!.resolveAppActivityOpenLaunch(openRequestId)
          ),
          // Data-root transitions retire streams under their original Runtime
          // authority before it becomes unavailable. An aborted transition can
          // still use these owners to open fresh resources.
          quiesceFormalAppResources: async () => {
            await desktopFormalHostOwner?.invalidateResources();
          },
          disposeFormalAppResources,
          // @nimi-authority: rule.nimi.desktop.shell-ui.r066
          restoreFormalAppResources: async () => {
            if (unregistered) throw new Error('runtime-bridge-unregistered');
            if (!formalOwnersStopped) return false;
            // A failed quit can leave Home open after these owners were
            // permanently disposed. Finish their cleanup before replacing
            // them; never revive old scopes or abandon pending native closes.
            await disposeFormalAppResources();
            if (unregistered) throw new Error('runtime-bridge-unregistered');
            desktopFormalHostOwner = createDesktopFormalOwner();
            formalOwnersStopped = false;
            return true;
          },
        }
      : {}),
    unregister: () => {
      unregistered = true;
      oauthCallbacks.close();
      input.standardShellHost?.chromeHost?.dispose();
      rendererStreams.dispose();
      input.ipcMain.removeHandler?.(invokeChannel);
      for (const stream of desktopStreams.values()) stream.cancel();
      cancelRuntimeUnaries(desktopUnaries, 'Electron Runtime bridge was unregistered during unary');
      desktopStreams.clear();
      desktopUnaries.clear();
      unsubscribeDesktopInvalidation?.();
      desktopAccountHost?.close();
      void desktopFormalHostOwner?.dispose();
      void clientPromise?.then((client) => client.close()).catch(() => undefined);
    },
  };
}

let electronHostUnaryRequestCounter = 0;

function createElectronHostUnaryRequestId(): string {
  electronHostUnaryRequestCounter += 1;
  return `electron-host-unary-${Date.now()}-${electronHostUnaryRequestCounter}`;
}

function duplicateElectronRuntimeUnaryRequest(requestId: string): NimiElectronShellHostError {
  return new NimiElectronShellHostError({
    code: 'invalid-payload',
    message: 'Electron Runtime unary request identity is already active',
    reasonCode: 'electron-runtime-unary-request-active',
    actionHint: 'use_unique_runtime_unary_request_id',
    details: { requestId },
  });
}

function resolveElectronStandardShellCapabilitySet(
  standardShellHost: RegisterNimiElectronRuntimeBridgeInput['standardShellHost'],
): ResolvedElectronStandardShellCapabilitySet | undefined {
  if (standardShellHost?.allowAllStandardShellCommands) {
    return {
      allowAllStandardShellCommands: true,
      capabilitySetRef: 'electron-full-standard-shell-explicit',
      allowedCommands: STANDARD_SHELL_COMMAND_SET,
    };
  }
  const normalized = normalizeText(standardShellHost?.capabilitySetRef);
  if (!normalized) {
    return undefined;
  }
  const capabilitySet = NIMI_STANDARD_SHELL_CAPABILITY_SETS.find((entry) => entry.setId === normalized);
  if (!capabilitySet) {
    throw createElectronCapabilitySetUnknownError(normalized);
  }
  return {
    allowAllStandardShellCommands: false,
    capabilitySetRef: normalized,
    allowedCommands: new Set(capabilitySet.allowedCommands),
  };
}

function assertElectronStandardShellCommandAllowed(
  command: string,
  commandKind: NimiElectronHostCommandKind,
  capabilitySet: ResolvedElectronStandardShellCapabilitySet | undefined,
  appId: string,
  hasStandardShellHost: boolean,
): void {
  if (commandKind !== 'standard') {
    return;
  }
  if (!capabilitySet) {
    if (!hasStandardShellHost) {
      return;
    }
    throw createElectronCapabilityPolicyRequiredError(command, appId);
  }
  if (capabilitySet.allowAllStandardShellCommands || capabilitySet.allowedCommands.has(command)) {
    return;
  }
  throw createElectronCapabilityNotInHostSetError(command, capabilitySet.capabilitySetRef);
}
