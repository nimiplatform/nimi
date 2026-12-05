import {
  DesktopSourceRuntimeUnavailableError,
  sourceRuntimeBootstrapFailureMessage,
} from './source-runtime-bootstrap.js';

export type DesktopBootstrapFailurePresentation = Readonly<{
  readonly failureCode: string;
  readonly failureMessage: string;
  readonly isSourceRuntimeUnavailable: boolean;
  readonly stderrLines: readonly string[];
  readonly dialog: Readonly<{ readonly title: string; readonly message: string }> | null;
}>;

export function createDesktopBootstrapError(
  reasonCode: string,
  message: string,
): Error & { readonly reasonCode: string } {
  return Object.assign(new Error(message), { reasonCode });
}

export function desktopBootstrapFailureCode(error: unknown): string {
  if (!error || typeof error !== 'object') return 'desktop-bootstrap-failed';
  for (const key of ['reasonCode', 'code', 'message'] as const) {
    const value = (error as Readonly<Record<string, unknown>>)[key];
    if (typeof value === 'string' && /^[a-z][a-z0-9-]{0,127}$/u.test(value)) return value;
  }
  return 'desktop-bootstrap-failed';
}

export function desktopBootstrapFailureMessage(error: unknown): string {
  if (error instanceof DesktopSourceRuntimeUnavailableError) {
    return sourceRuntimeBootstrapFailureMessage(error.runtimeReasonCode);
  }
  const direct = extractBootstrapErrorText(error);
  if (direct) return direct;
  if (error && typeof error === 'object' && 'cause' in error) {
    const nested = extractBootstrapErrorText((error as { readonly cause?: unknown }).cause);
    if (nested) return nested;
  }
  return desktopBootstrapFailureCode(error);
}

export function extractBootstrapErrorText(value: unknown): string {
  const raw = value instanceof Error
    ? value.message
    : typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'message' in value && typeof value.message === 'string'
        ? value.message
        : '';
  const sanitized = raw.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim();
  return sanitized ? sanitized.slice(0, 512) : '';
}

export function resolveDesktopBootstrapFailurePresentation(
  error: unknown,
  options: Readonly<{
    readonly sourcePerUserRuntimeD2: boolean;
    readonly avatarOnlyDevelopmentMode: boolean;
  }>,
): DesktopBootstrapFailurePresentation {
  const failureCode = desktopBootstrapFailureCode(error);
  const failureMessage = desktopBootstrapFailureMessage(error);
  const isSourceRuntimeUnavailable = error instanceof DesktopSourceRuntimeUnavailableError;
  const diagnostic: Record<string, unknown> = {
    status: 'failed',
    mode: options.avatarOnlyDevelopmentMode ? 'avatar-only' : 'desktop',
    failureCode,
    message: failureMessage,
  };
  if (isSourceRuntimeUnavailable) {
    diagnostic.runtimeReasonCode = error.runtimeReasonCode;
  }
  const stderrLines: string[] = [
    `[desktop-bootstrap] ${failureCode}: ${failureMessage}\n`,
    `[desktop-bootstrap] ${JSON.stringify(diagnostic)}\n`,
  ];
  if (options.avatarOnlyDevelopmentMode) {
    return {
      failureCode,
      failureMessage,
      isSourceRuntimeUnavailable,
      stderrLines,
      dialog: null,
    };
  }
  const dialogMessage = isSourceRuntimeUnavailable
    ? sourceRuntimeBootstrapFailureMessage(error.runtimeReasonCode || failureCode)
    : options.sourcePerUserRuntimeD2
      ? (failureMessage && failureMessage !== failureCode
        ? `Nimi Home bootstrap failed (${failureCode}): ${failureMessage}`
        : `Nimi Home bootstrap failed (${failureCode}). Inspect the terminal output for details.`)
      : 'The verified Desktop carrier could not be initialized. Repair the Nimi installation and try again.';
  return {
    failureCode,
    failureMessage,
    isSourceRuntimeUnavailable,
    stderrLines,
    dialog: {
      title: 'Nimi could not start safely',
      message: dialogMessage,
    },
  };
}
