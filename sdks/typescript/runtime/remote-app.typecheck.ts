import type { NimiAppRuntimeClient, NimiLocalAppClient } from '@nimiplatform/sdk/app';
import type { RemoteRuntimeAppConnection } from '@nimiplatform/sdk/runtime/remote';

declare const remote: RemoteRuntimeAppConnection;
declare const native: NimiLocalAppClient;

const common: NimiAppRuntimeClient = remote;
const observer: NimiAppRuntimeClient['embodiment'] = native.embodiment;
void observer.snapshot;
void common.embodiment.subscribe;
void native.embodiment.request;
void native.embodiment.receive;

// @ts-expect-error A portable consumer cannot request a native display.
void common.embodiment.request;
// @ts-expect-error A portable consumer cannot receive a native display.
void common.embodiment.receive;
// @ts-expect-error A remote connection cannot launch a display on the host.
void remote.embodiment.request;
// @ts-expect-error Display delivery requires a native receiver.
void remote.embodiment.receive;
// @ts-expect-error A remote App cannot acquire manager methods by naming a target.
void remote.management;
// @ts-expect-error A native App client cannot select another App's AIConfig.
void native.appAIConfig;
