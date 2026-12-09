import { createRendererFlowId, logRendererEvent } from '@nimiplatform/kit/telemetry';

import {
  bootstrapRuntime,
  disposeRuntimeBootstrap,
} from '@renderer/infra/bootstrap/runtime-bootstrap';
import type { DesktopRendererLifecyclePort } from './lifecycle-port.js';

const DESKTOP_BOOTSTRAP_TIMEOUT_MS = 25_000;

export function connectProductionBootstrap(
  lifecycle: DesktopRendererLifecyclePort,
): () => void {
  const flowId = createRendererFlowId('renderer-bootstrap');
  let active = true;
  let settled = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  logRendererEvent({
    level: 'info',
    area: 'renderer-bootstrap',
    message: 'phase:bootstrap:start',
    flowId,
    details: { startedAt: new Date().toISOString() },
  });

  timeoutId = setTimeout(() => {
    if (!active || settled) return;
    logRendererEvent({
      level: 'warn',
      area: 'renderer-bootstrap',
      message: 'phase:bootstrap:slow',
      flowId,
      details: { timeoutMs: DESKTOP_BOOTSTRAP_TIMEOUT_MS },
    });
  }, DESKTOP_BOOTSTRAP_TIMEOUT_MS);

  void bootstrapRuntime(lifecycle).then(() => {
    if (!active || settled) return;
    settled = true;
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = null;
    lifecycle.setBootstrapReady(true);
    lifecycle.setBootstrapError(null);
    logRendererEvent({
      level: 'info',
      area: 'renderer-bootstrap',
      message: 'phase:bootstrap-watchdog:done',
      flowId,
    });
  }).catch((error) => {
    if (!active || settled) return;
    settled = true;
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = null;
    const message = error instanceof Error ? error.message : String(error || 'bootstrap failed');
    lifecycle.setBootstrapError(message);
    lifecycle.setBootstrapReady(false);
    lifecycle.setStatusBanner({
      kind: 'error',
      message: `${lifecycle.translate('Bootstrap.startFailedPrefix')}: ${message}`,
    });
    logRendererEvent({
      level: 'error',
      area: 'renderer-bootstrap',
      message: 'phase:bootstrap-watchdog:failed',
      flowId,
      details: { error: message },
    });
  });

  return () => {
    active = false;
    if (timeoutId) clearTimeout(timeoutId);
    void disposeRuntimeBootstrap();
  };
}
