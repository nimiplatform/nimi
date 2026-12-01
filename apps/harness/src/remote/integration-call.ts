import type { NimiAppScope } from '@nimiplatform/kit/auth/app';

export function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      cause => { signal.removeEventListener('abort', onAbort); reject(cause); },
    );
  });
}

/** Wait for the result of one accepted call. Never re-invoke a write on a lost reply. */
export async function invokeSessionOperation(scope: NimiAppScope, targetRef: string, operation: string, input: object, signal: AbortSignal) {
  signal.throwIfAborted();
  const call = await raceAbort(
    scope.client.integration.invoke({ targetRef, operation, inputJson: JSON.stringify(input) }),
    signal,
  );
  return readSessionCall(scope, call, signal);
}

export async function readSessionCall(scope: NimiAppScope, initial: Awaited<ReturnType<NimiAppScope['client']['integration']['getCall']>>, signal: AbortSignal) {
  let call = initial;
  const deadline = Date.now() + 30000;
  while (call.status === 'accepted') {
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('The PC has not returned a result yet.');
    await raceAbort(new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 350);
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }), signal);
    signal.throwIfAborted();
    call = await raceAbort(scope.client.integration.getCall({ callId: call.callId }), signal);
  }
  signal.throwIfAborted();
  if (call.status !== 'completed') throw new Error(call.errorCode || `PC request ${call.status}.`);
  return call.resultJson;
}
