import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppAiChatPanel } from '../src/ui.js';
import type { UseAppAiChatSessionResult } from '../src/runtime.js';

(
  globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  }
).IS_REACT_ACT_ENVIRONMENT = true;

function flush() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function dispatchTextareaValue(element: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
      await flush();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

function makeSession(overrides: Partial<UseAppAiChatSessionResult> = {}): UseAppAiChatSessionResult {
  return {
    messages: [],
    isStreaming: false,
    canCancel: false,
    error: null,
    isOutcomeUncertain: false,
    canManualRetry: false,
    sendPrompt: vi.fn(async () => {}),
    retryLastPrompt: vi.fn(async () => {}),
    cancelCurrent: vi.fn(),
    cancelAndWait: vi.fn(async () => overrides.messages ?? []),
    resetMessages: vi.fn(),
    setMessages: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('AppAiChatPanel', () => {
  it('sends prompt content through the session', async () => {
    const session = makeSession();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} />);
      await flush();
    });

    const textarea = container.querySelector('textarea');
    expect(textarea).toBeTruthy();
    await act(async () => {
      dispatchTextareaValue(textarea as HTMLTextAreaElement, 'hello panel');
      await flush();
    });

    await act(async () => {
      const buttons = Array.from(container?.querySelectorAll('button') || []);
      buttons[buttons.length - 1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
    });

    expect(session.sendPrompt).toHaveBeenCalledWith('hello panel');
  });

  it('switches the primary action to cancel while streaming', async () => {
    const session = makeSession({
      isStreaming: true,
      canCancel: true,
      messages: [{
        id: 'assistant-1',
        role: 'assistant',
        content: 'Partial reply',
        timestamp: new Date().toISOString(),
        status: 'streaming',
      }],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} cancelLabel="Stop" />);
      await flush();
    });

    expect(container.textContent).toContain('Stop');

    await act(async () => {
      const buttons = Array.from(container?.querySelectorAll('button') || []);
      buttons[buttons.length - 1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
    });

    expect(session.cancelCurrent).toHaveBeenCalledTimes(1);
  });

  it('renders default status text for canceled assistant messages', async () => {
    const session = makeSession({
      messages: [{
        id: 'assistant-2',
        role: 'assistant',
        content: 'Partial reply',
        timestamp: new Date().toISOString(),
        status: 'canceled',
      }],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} />);
      await flush();
    });

    expect(container.textContent).toContain('Canceled');
  });

  it('renders manual retry button with uncertain-outcome hint and calls retryLastPrompt', async () => {
    const session = makeSession({
      error: 'Request timed out',
      isOutcomeUncertain: true,
      canManualRetry: true,
      messages: [
        {
          id: 'user-1',
          role: 'user',
          content: 'Hello cloud',
          timestamp: new Date().toISOString(),
          status: 'complete',
        },
        {
          id: 'assistant-err',
          role: 'assistant',
          content: 'Error: Request timed out',
          timestamp: new Date().toISOString(),
          status: 'error',
          error: 'Request timed out',
          isOutcomeUncertain: true,
          canManualRetry: true,
        },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} retryLabel="Retry now" />);
      await flush();
    });

    expect(container.textContent).toContain('Previous request outcome is unknown; retrying starts a new request and may incur charges.');
    const retryButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Retry now',
    );
    expect(retryButton).toBeTruthy();

    await act(async () => {
      retryButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flush();
    });

    expect(session.retryLastPrompt).toHaveBeenCalledTimes(1);
  });

  it('hides manual retry button for deterministic non-retryable errors', async () => {
    const session = makeSession({
      error: 'Invalid input',
      isOutcomeUncertain: false,
      canManualRetry: false,
      messages: [
        {
          id: 'assistant-err',
          role: 'assistant',
          content: 'Error: Invalid input',
          timestamp: new Date().toISOString(),
          status: 'error',
          error: 'Invalid input',
          isOutcomeUncertain: false,
          canManualRetry: false,
        },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} retryLabel="Retry" />);
      await flush();
    });

    const retryButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Retry',
    );
    expect(retryButton).toBeUndefined();
  });

  it('hides manual retry button for restored historical failed messages when session has no live retry payload', async () => {
    const session = makeSession({
      error: null,
      isOutcomeUncertain: false,
      canManualRetry: false,
      messages: [
        {
          id: 'user-restored',
          role: 'user',
          content: 'Earlier question',
          timestamp: new Date().toISOString(),
          status: 'complete',
        },
        {
          id: 'assistant-restored-err',
          role: 'assistant',
          content: 'Error: Request timed out',
          timestamp: new Date().toISOString(),
          status: 'error',
          error: 'Request timed out',
          isOutcomeUncertain: true,
          canManualRetry: true,
        },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} retryLabel="Retry" />);
      await flush();
    });

    const retryButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Retry',
    );
    expect(retryButton).toBeUndefined();
  });

  it('uses non-billing local uncertain-outcome hint for local uncertain failures', async () => {
    const session = makeSession({
      error: 'Local stream interrupted',
      isOutcomeUncertain: true,
      isLocalOutcomeUncertain: true,
      canManualRetry: true,
      messages: [
        {
          id: 'user-local-1',
          role: 'user',
          content: 'Hello local',
          timestamp: new Date().toISOString(),
          status: 'complete',
        },
        {
          id: 'assistant-local-err',
          role: 'assistant',
          content: 'Error: Local stream interrupted',
          timestamp: new Date().toISOString(),
          status: 'error',
          error: 'Local stream interrupted',
          isOutcomeUncertain: true,
          isLocalOutcomeUncertain: true,
          canManualRetry: true,
        },
      ],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<AppAiChatPanel session={session} retryLabel="Retry local" />);
      await flush();
    });

    expect(container.textContent).toContain('Previous local request outcome is unknown; retrying starts a new request.');
    expect(container.textContent).not.toContain('may incur charges');
    const retryButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Retry local',
    );
    expect(retryButton).toBeTruthy();
  });
});
