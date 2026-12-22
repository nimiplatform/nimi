import { runtimeStatusIsMaintenance } from './runtime-maintenance.js';

type ServicePrefix = '' | 'directory-';
type RegistrationOperation = `${ServicePrefix}${'status' | 'register' | 'unregister'}` | 'open-settings';
type CommandNames = { readonly status: string; readonly start: string; readonly restart: string };
type LifecycleHost = { stop(): Promise<void>; invoke(command: string, names: CommandNames): Promise<unknown> };

export type MacOSRuntimeServicePorts = {
  readonly registration: (operation: RegistrationOperation) => Promise<number>;
  readonly directoryReady: () => boolean;
  readonly socketsReady: () => boolean;
  readonly showApproval: () => Promise<boolean>;
  readonly runtimeEndpoint: string;
};

export async function unregisterDesktopMacOSRuntimeServices(
  registration: MacOSRuntimeServicePorts['registration'],
): Promise<void> {
  if (await registration('unregister') !== 0 || await registration('directory-unregister') !== 0) {
    throw new Error('Nimi background services could not be unregistered. The application was retained.');
  }
}

// @nimi-authority: rule.nimi.runtime.protected-session.r006
// Home's installed host owns registration and repair choices. Kit only carries
// the exact native operation and protected Runtime status/restart requests.
export function createDesktopMacOSRuntimeServiceHost(base: LifecycleHost, ports: MacOSRuntimeServicePorts) {
  let registrationInFlight: Promise<number> | undefined;
  let startRequested = false;
  const registerAfterUnregister = async (prefix: ServicePrefix) => {
    if (await ports.registration(`${prefix}unregister`) !== 0) throw new Error('runtime-service-unavailable');
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await ports.registration(`${prefix}register`);
      } catch (error) {
        // BTM can report NotRegistered before its cached disposition accepts
        // re-registration. Retry only this observed post-unregister state;
        // approval requirements and persistent failures still reach the UI.
        if (attempt >= 9 || !(error instanceof Error)
          || error.message !== 'runtime-service-unavailable'
          || await ports.registration(`${prefix}status`) !== 0) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, 500));
      }
    }
  };
  const prepare = () => {
    registrationInFlight ??= (async () => {
      const before = await ports.registration('status');
      const repair = before === 1 && !ports.socketsReady();
      // macOS clears /var/run on boot. launchd has no ordering guarantee
      // between the one-shot directory job and the socket-activated Runtime.
      let directory = await ports.registration('directory-status');
      if (directory === 0 || directory === 3) directory = await ports.registration('directory-register');
      else if (directory === 1 && (repair || !ports.directoryReady())) {
        directory = await registerAfterUnregister('directory-');
      }
      if (directory === 2) {
        // On first install the PKG has already provisioned the directory.
        // Submit both jobs for approval before opening System Settings.
        if ((before === 0 || before === 3) && ports.directoryReady()) await ports.registration('register');
        return directory;
      }
      if (directory !== 1) return directory;
      const deadline = Date.now() + 5_000;
      while (!ports.directoryReady()) {
        if (Date.now() >= deadline) throw new Error('runtime-service-repair-required');
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
      // A fresh bundle can have no Background Task Management record yet.
      // Let registration validate the fixed embedded service for either
      // absent state; status alone must not strand first installation.
      if (before === 0 || before === 3) return ports.registration('register');
      if (repair) return registerAfterUnregister('');
      return before;
    })().finally(() => { registrationInFlight = undefined; });
    return registrationInFlight;
  };
  const pending = (registration: number) => ({
    running: false,
    managed: true,
    launchMode: 'RELEASE',
    grpcAddr: ports.runtimeEndpoint,
    lastError: registration === 2
      ? 'runtime-service-approval-required'
      : registration === 3 ? 'runtime-service-repair-required' : 'runtime-service-unavailable',
  });
  return {
    /**
     * Registers and starts the service. 'approval-pending' means Home must stop
     * for administrator approval; 'maintenance' means the Runtime is reachable
     * but refused its stored data and Home continues to its recovery page.
     */
    async prepare(names: CommandNames): Promise<'ready' | 'maintenance' | 'approval-pending'> {
      const registration = await prepare();
      if (registration === 1) {
        // Registration precedes Runtime launch and protected connection
        // verification. Bootstrap must wait for the existing lifecycle host
        // to confirm running before its first Product Control read.
        const deadline = Date.now() + 10_000;
        let command = names.start;
        for (;;) {
          try {
            startRequested = true;
            const state = await base.invoke(command, names) as { running?: boolean; lastError?: string } | null;
            if (state?.running === true) return 'ready';
            if (runtimeStatusIsMaintenance(state)) return 'maintenance';
            if (Date.now() >= deadline) throw new Error(state?.lastError || 'runtime-service-unavailable');
          } catch (error) {
            const failure = error as { reasonCode?: unknown; details?: { retryable?: unknown } } | null;
            if (failure?.reasonCode !== 'runtime-service-unavailable'
              || failure.details?.retryable !== true
              || Date.now() >= deadline) throw error;
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          command = names.status;
        }
      }
      if (registration !== 2) throw new Error(pending(registration).lastError);
      if (await ports.showApproval()) await ports.registration('open-settings');
      // Home must stop bootstrap until the administrator approves. Continuing
      // into renderer auto-start would immediately repeat a dismissed prompt.
      return 'approval-pending';
    },
    async stop(): Promise<void> {
      // An approval-only bootstrap never requested a Runtime process. Once
      // startup was attempted, only native process observation can prove stop.
      if (startRequested) await base.stop();
    },
    async invoke(command: string, names: CommandNames): Promise<unknown> {
      const registration = command === names.start ? await prepare() : await ports.registration('status');
      if (registration !== 1) {
        if (registration === 2 && command === names.start && await ports.showApproval()) {
          await ports.registration('open-settings');
        }
        return pending(registration);
      }
      if (command === names.start) startRequested = true;
      return base.invoke(command, names);
    },
  };
}
