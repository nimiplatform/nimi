import {
  NIMI_STANDARD_SHELL_COMMANDS,
  isNimiStandardShellErrorEnvelope,
} from '@nimiplatform/kit/shell/capabilities';
import {
  createNimiContentRefusalObserver,
  createNimiScenarioJobRefusalObserver,
  getNimiContentRefusalPresentationEpoch,
  reportNimiContentRefusal,
} from './content-refusal.js';
import { BridgeError, invokeChecked } from './invoke.js';
import { listenShell } from './shell-api.js';
import { assertRecord } from './types.js';
import type { JsonObject } from './types.js';
import {
  MAX_IDENTIFIER_LENGTH,
  assertProjectionKeys,
  parseSafeProjection,
  requiredText,
} from './local-app-validation.js';

export type NimiLocalAppStream<T> = {
  readonly events: AsyncIterable<T>;
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppConversationSubscription = {
  readonly events: AsyncIterable<unknown>;
  readonly cancel: () => Promise<void>;
};

export type NimiLocalAppRealtimeSubscription = NimiLocalAppConversationSubscription;

export async function openNimiLocalAppAIStream<T>(
  command: string,
  payload: JsonObject,
  parser: (value: unknown) => T,
  jobId?: string,
): Promise<NimiLocalAppStream<T>> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const openedAtMs = Date.now();
  const opened = await invokeChecked(command, { payload }, (value) => {
    const record = assertRecord(value, `${command}: stream open is invalid`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'AI stream');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppAIEventSubscription(
    command,
    opened.subscriptionId,
    parser,
    refusalEpoch,
    jobId ? createNimiScenarioJobRefusalObserver(jobId, refusalEpoch, openedAtMs) : undefined,
  );
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload: event }) => subscription.accept(event)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return Object.freeze({
    events: subscription.events,
    cancel: () => subscription.cancel(),
  });
}

export async function subscribeNimiLocalAppRealtime(
  command: string,
  input: JsonObject,
): Promise<NimiLocalAppRealtimeSubscription> {
  const refusalEpoch = getNimiContentRefusalPresentationEpoch();
  const opened = await invokeChecked(command, { payload: input }, (value) => {
    const record = assertRecord(value, `${command} returned invalid payload`);
    assertProjectionKeys(record, ['subscriptionId', 'eventName'], command, 'Realtime subscription');
    return {
      subscriptionId: requiredText(record.subscriptionId, 'subscriptionId', command, MAX_IDENTIFIER_LENGTH),
      eventName: requiredText(record.eventName, 'eventName', command, MAX_IDENTIFIER_LENGTH),
    };
  });
  const subscription = new LocalAppRealtimeEventSubscription(command, opened.subscriptionId, refusalEpoch);
  try {
    subscription.attach(await listenShell(opened.eventName, ({ payload }) => subscription.accept(payload)));
  } catch (error) {
    await subscription.cancel().catch(() => undefined);
    throw error;
  }
  return subscription;
}

class LocalAppAIEventSubscription<T> implements NimiLocalAppStream<T> {
  private readonly observeRefusal: (value: unknown) => void;
  readonly events: AsyncIterable<T> = this;
  private readonly queued: T[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<T>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly parser: (value: unknown) => T,
    private readonly refusalEpoch: number,
    observeRefusal?: (value: unknown) => void,
  ) {
    this.observeRefusal = observeRefusal ?? createNimiContentRefusalObserver(subscriptionId, false, refusalEpoch);
  }

  attach(unlisten: () => void): void { if (this.done) unlisten(); else this.unlisten = unlisten; }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.next(), return: async () => { await this.cancel(); return { done: true, value: undefined }; } };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return this.cancelPromise = Promise.resolve();
    this.finish();
    this.cancelPromise = invokeChecked(this.command, { payload: { action: 'cancel', subscriptionId: this.subscriptionId } }, (value) => {
      const record = assertRecord(value, `${this.command}: cancel result is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'AI stream cancel');
      if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
        throw new Error(`${this.command}: cancel result is invalid`);
      }
    });
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command}: stream event is invalid`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'AI stream completion');
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'AI stream error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure);
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: stream event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'AI stream event');
      let event: T;
      try {
        event = this.parser(record.event);
        this.observeRefusal(event);
      } catch (error) {
        throw new BridgeError(
          error instanceof Error && !(error instanceof BridgeError)
            ? error.message : 'Local-app AI stream result is invalid',
          this.command,
          {
            code: 'invalid-payload',
            reasonCode: 'renderer-standard-shell-result-invalid',
            actionHint: 'inspect_standard_shell_host_result',
            source: 'renderer',
          },
        );
      }
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else throw new Error(`${this.command}: stream buffer is exhausted`);
    } catch (error) { this.fail(error); void this.cancel().catch(() => undefined); }
  }

  private next(): Promise<IteratorResult<T>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift()! });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

export class LocalAppConversationEventSubscription implements NimiLocalAppConversationSubscription {
  private readonly observeRefusal: (value: unknown) => void;
  readonly events: AsyncIterable<unknown> = this;
  private readonly queued: unknown[] = [];
  private readonly waiting: Array<{
    resolve: (result: IteratorResult<unknown>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly refusalEpoch: number,
    private readonly parseEvent: (value: unknown) => JsonObject,
  ) { this.observeRefusal = createNimiContentRefusalObserver(subscriptionId, true, refusalEpoch); }

  attach(unlisten: () => void): void {
    if (this.done) unlisten();
    else this.unlisten = unlisten;
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) {
      this.cancelPromise = Promise.resolve();
      return this.cancelPromise;
    }
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command} returned invalid cancel payload`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'conversation cancel');
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: conversation cancel projection is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command} emitted invalid payload`);
      if (record.subscriptionId !== this.subscriptionId) {
        throw new Error(`${this.command}: subscription binding is invalid`);
      }
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'conversation completion');
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'conversation error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure);
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: conversation event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'conversation event');
      const event = this.parseEvent(record.event);
      this.observeRefusal(event);
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else {
        const error = new BridgeError('Local-app conversation event buffer is exhausted', this.command, {
          code: 'resource-exhausted',
          reasonCode: 'renderer-local-app-conversation-buffer-exhausted',
          actionHint: 'consume_or_cancel_conversation_subscription',
          source: 'renderer',
          details: { retryable: true, diagnosticStage: 'renderer_local_app_conversation_buffer_overflow' },
        });
        this.fail(error);
        void this.cancel().catch(() => undefined);
      }
    } catch (error) {
      this.fail(error instanceof BridgeError ? error : new BridgeError(
        error instanceof Error ? error.message : 'Local-app conversation event is invalid',
        this.command,
        {
          code: 'invalid-payload',
          reasonCode: 'renderer-standard-shell-result-invalid',
          actionHint: 'inspect_standard_shell_host_result',
          source: 'renderer',
        },
      ));
    }
  }

  private next(): Promise<IteratorResult<unknown>> {
    if (this.queued.length > 0) {
      return Promise.resolve({ done: false, value: this.queued.shift() });
    }
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

class LocalAppRealtimeEventSubscription implements NimiLocalAppRealtimeSubscription {
  readonly events: AsyncIterable<unknown> = this;
  private readonly queued: unknown[] = [];
  private readonly waiting: Array<{ resolve: (result: IteratorResult<unknown>) => void; reject: (error: unknown) => void }> = [];
  private unlisten: (() => void) | undefined;
  private terminalError: unknown;
  private done = false;
  private remoteCompleted = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(private readonly command: string, private readonly subscriptionId: string, private readonly refusalEpoch: number) {}

  attach(unlisten: () => void): void { if (this.done) unlisten(); else this.unlisten = unlisten; }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return { next: () => this.next(), return: async () => { await this.cancel(); return { done: true, value: undefined }; } };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    if (this.remoteCompleted) return (this.cancelPromise = Promise.resolve());
    this.finish();
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command} returned invalid cancel payload`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, 'Realtime cancel');
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: Realtime cancel projection is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  accept(value: unknown): void {
    if (this.done) return;
    try {
      const record = assertRecord(value, `${this.command} emitted invalid payload`);
      if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
      if (record.eventType === 'completed') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType'], this.command, 'Realtime completion');
        this.remoteCompleted = true;
        this.finish();
        return;
      }
      if (record.eventType === 'error') {
        assertProjectionKeys(record, ['subscriptionId', 'eventType', 'error'], this.command, 'Realtime error');
        const failure = parseConversationStreamError(record.error, this.command);
        reportNimiContentRefusal({ presentationEpoch: this.refusalEpoch, correlation: this.subscriptionId, reasonCode: failure.reasonCode, metadata: failure.details?.reasonMetadata });
        this.fail(failure);
        return;
      }
      if (record.eventType !== 'next') throw new Error(`${this.command}: Realtime event type is invalid`);
      assertProjectionKeys(record, ['subscriptionId', 'eventType', 'event'], this.command, 'Realtime event');
      const event = parseSafeProjection(record.event, this.command);
      // @nimi-authority: rule.nimi.sdks.realm-consumer.r048
      const eventKeys = this.command === NIMI_STANDARD_SHELL_COMMANDS['local-app.realmRealtimeSubscribe']
        ? ['realtimeSessionId', 'channelId', 'subscriptionId', 'generation', 'sequence', 'correlationId', 'occurredAt', 'event']
        : ['control', 'event'];
      assertProjectionKeys(event, eventKeys, this.command, 'Realtime event payload');
      const waiter = this.waiting.shift();
      if (waiter) waiter.resolve({ done: false, value: event });
      else if (this.queued.length < 32) this.queued.push(event);
      else throw new BridgeError('Local-app Realtime event buffer is exhausted', this.command, {
        code: 'resource-exhausted', reasonCode: 'renderer-local-app-realtime-buffer-exhausted',
        actionHint: 'consume_or_cancel_realtime_subscription', source: 'renderer',
        details: { retryable: true, diagnosticStage: 'renderer_local_app_realtime_buffer_overflow' },
      });
    } catch (error) {
      this.fail(error);
      void this.cancel().catch(() => undefined);
    }
  }

  private next(): Promise<IteratorResult<unknown>> {
    if (this.queued.length > 0) return Promise.resolve({ done: false, value: this.queued.shift() });
    if (this.terminalError) return Promise.reject(this.terminalError);
    if (this.done) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.resolve({ done: true, value: undefined });
  }

  private fail(error: unknown): void {
    if (this.done) return;
    this.terminalError = error;
    this.done = true;
    this.unlisten?.();
    this.unlisten = undefined;
    for (const waiter of this.waiting.splice(0)) waiter.reject(error);
  }
}

export class LocalAppPullSubscription implements NimiLocalAppConversationSubscription {
  readonly events: AsyncIterable<unknown> = this;
  private done = false;
  private cancelPromise: Promise<void> | undefined;

  constructor(
    private readonly command: string,
    private readonly subscriptionId: string,
    private readonly label: string,
  ) {}

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => this.next(),
      return: async () => {
        await this.cancel();
        return { done: true, value: undefined };
      },
    };
  }

  cancel(): Promise<void> {
    if (this.cancelPromise) return this.cancelPromise;
    this.done = true;
    this.cancelPromise = invokeChecked(
      this.command,
      { payload: { action: 'cancel', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: cancel result is invalid`);
        assertProjectionKeys(record, ['subscriptionId', 'closed'], this.command, `${this.label} cancel`);
        if (record.subscriptionId !== this.subscriptionId || typeof record.closed !== 'boolean') {
          throw new Error(`${this.command}: cancel result is invalid`);
        }
      },
    );
    return this.cancelPromise;
  }

  private async next(): Promise<IteratorResult<unknown>> {
    if (this.done) return { done: true, value: undefined };
    const result = await invokeChecked(
      this.command,
      { payload: { action: 'next', subscriptionId: this.subscriptionId } },
      (value) => {
        const record = assertRecord(value, `${this.command}: next result is invalid`);
        if (record.completed === true) {
          assertProjectionKeys(record, ['subscriptionId', 'completed'], this.command, `${this.label} completion`);
          if (record.subscriptionId !== this.subscriptionId) throw new Error(`${this.command}: subscription binding is invalid`);
          return { completed: true as const };
        }
        assertProjectionKeys(record, ['subscriptionId', 'completed', 'event'], this.command, `${this.label} event`);
        if (record.subscriptionId !== this.subscriptionId || record.completed !== false) {
          throw new Error(`${this.command}: subscription binding is invalid`);
        }
        return { completed: false as const, event: parseSafeProjection(record.event, this.command) };
      },
    );
    if (result.completed) {
      this.done = true;
      return { done: true, value: undefined };
    }
    return { done: false, value: result.event };
  }
}

export function parseConversationStreamError(value: unknown, command: string): BridgeError {
  const envelope = assertRecord(value, `${command} emitted invalid error`);
  if (!isNimiStandardShellErrorEnvelope(envelope)) {
    throw new Error(`${command}: conversation error envelope is invalid`);
  }
  return new BridgeError(envelope.reasonCode, command, envelope);
}
