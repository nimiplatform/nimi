import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopMacOSRuntimeServiceHost } from '../src-electron/macos-runtime-service.js';
import { createNimiElectronFixedRuntimeLifecycleHostForBinding } from '../../../kit/shell/electron/src/main/runtime-lifecycle-host.js';

const names = { status: 'status', start: 'start', restart: 'restart' };

test('a newly installed service without a BTM record attempts native registration', async () => {
  const operations: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async () => { throw new Error('service is not approved yet'); },
  }, {
    registration: async (operation) => { operations.push(operation); return operation.endsWith('status') ? 3 : 2; },
    directoryReady: () => true, socketsReady: () => false,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'approval-pending');
  assert.deepEqual(operations, ['status', 'directory-status', 'directory-register', 'register']);
});

test('opening settings stops bootstrap until the native approval state changes', async () => {
  const operations: string[] = [];
  let registrationStatus = 2;
  let prompts = 0;
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async () => {
      assert.equal(registrationStatus, 1, 'protected Runtime is queried only after approval');
      return { running: true };
    },
  }, {
    registration: async (operation) => { operations.push(operation); return registrationStatus; },
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => { prompts += 1; return true; },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'approval-pending');
  assert.deepEqual(operations, ['status', 'directory-status', 'open-settings']);
  registrationStatus = 1;
  assert.equal(await host.prepare(names), 'ready');
  assert.equal(prompts, 1);
});

test('pending administrator approval remains unavailable and does not repeatedly register', async () => {
  const operations: string[] = [];
  let registrationStatus = 0;
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async () => { throw new Error('protected Runtime must not be called before approval'); },
  }, {
    registration: async (operation) => {
      operations.push(operation);
      if (operation === 'directory-status') return 1;
      if (operation === 'register') registrationStatus = 2;
      return registrationStatus;
    },
    directoryReady: () => true, socketsReady: () => false,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  await host.prepare(names);
  assert.deepEqual(await host.invoke('status', names), {
    running: false, managed: true, launchMode: 'RELEASE',
    grpcAddr: 'protected-desktop-control', lastError: 'runtime-service-approval-required',
  });
  await host.invoke('start', names);
  assert.deepEqual(operations, ['status', 'directory-status', 'register', 'status', 'status', 'directory-status']);
});

test('an explicit start repairs an enabled registration whose update removed the socket', async () => {
  const operations: string[] = [];
  const ownerResult = { running: false, lastError: 'runtime-starting' };
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async (command) => { operations.push(`runtime:${command}`); return ownerResult; },
  }, {
    registration: async (operation) => { operations.push(operation); return operation.endsWith('unregister') ? 0 : 1; },
    directoryReady: () => true, socketsReady: () => false,
    showApproval: async () => { throw new Error('already approved'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.invoke('start', names), ownerResult);
  assert.deepEqual(operations, ['status', 'directory-status', 'directory-unregister', 'directory-register', 'unregister', 'register', 'runtime:start']);
});

test('an update retries the temporary disabled BTM disposition after successful unregister', async () => {
  const operations: string[] = [];
  let status = 1;
  let attempts = 0;
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {}, invoke: async () => ({ running: true }) }, {
    registration: async (operation) => {
      operations.push(operation);
      if (operation === 'directory-unregister') return 0;
      if (operation === 'unregister') status = 0;
      if (operation === 'register') {
        if (attempts++ === 0) throw new Error('runtime-service-unavailable');
        status = 1;
      }
      return status;
    },
    directoryReady: () => true, socketsReady: () => false,
    showApproval: async () => { throw new Error('existing approval remains valid'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'ready');
  assert.deepEqual(operations, ['status', 'directory-status', 'directory-unregister', 'directory-register', 'unregister', 'register', 'status', 'register']);
});

test('an update does not retry a trust failure as temporary registration state', async () => {
  const operations: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {}, invoke: async () => ({ running: false }) }, {
    registration: async (operation) => {
      operations.push(operation);
      if (operation === 'register') throw new Error('runtime-service-untrusted');
      return operation.endsWith('unregister') ? 0 : 1;
    },
    directoryReady: () => true, socketsReady: () => false,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  await assert.rejects(host.prepare(names), /runtime-service-untrusted/);
  assert.deepEqual(operations, ['status', 'directory-status', 'directory-unregister', 'directory-register', 'unregister', 'register']);
});

test('bootstrap waits for protected Runtime running after registration', async () => {
  const commands: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async (command) => {
      commands.push(command);
      return { running: command === names.status };
    },
  }, {
    registration: async () => 1,
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => { throw new Error('already approved'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'ready');
  assert.deepEqual(commands, ['start', 'status']);
});

test('bootstrap propagates a protected Runtime failure instead of admitting the registered service', async () => {
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async () => { throw new Error('runtime-service-untrusted'); },
  }, {
    registration: async () => 1,
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  await assert.rejects(host.prepare(names), /runtime-service-untrusted/);
});

test('bootstrap retries unavailable status from the formal lifecycle adapter', async () => {
  let statusCalls = 0;
  const base = createNimiElectronFixedRuntimeLifecycleHostForBinding({
    fixedRuntimeServiceStart: async () => ({ status: 'ok', value: {
      state: 'start-pending', running: false, releasePosture: 'release', releaseVersion: '0.2.0',
    } }),
    fixedRuntimeServiceStatus: async () => ++statusCalls === 1
      ? { status: 'error', reasonCode: 'runtime-service-unavailable', retryable: true }
      : { status: 'ok', value: {
        state: 'running', running: true, releasePosture: 'release', releaseVersion: '0.2.0',
      } },
    fixedRuntimeServiceRestart: async () => { throw new Error('not used'); },
    fixedRuntimeServiceStop: async () => { throw new Error('not used'); },
  }, 'protected-desktop-control');
  const host = createDesktopMacOSRuntimeServiceHost(base, {
    registration: async () => 1,
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => { throw new Error('already approved'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'ready');
  assert.equal(statusCalls, 2);
});

test('bootstrap preserves non-retryable lifecycle failures', async () => {
  for (const [reasonCode, retryable] of [
    ['runtime-service-unavailable', false],
    ['runtime-service-untrusted', true],
  ] as const) {
    let calls = 0;
    const failure = async () => {
      calls += 1;
      return { status: 'error' as const, reasonCode, retryable };
    };
    const host = createDesktopMacOSRuntimeServiceHost(createNimiElectronFixedRuntimeLifecycleHostForBinding({
      fixedRuntimeServiceStart: failure,
      fixedRuntimeServiceStatus: failure,
      fixedRuntimeServiceStop: async () => ({ status: 'ok' as const, value: { state: 'stopped', running: false } }),
      fixedRuntimeServiceRestart: failure,
    }, 'protected-desktop-control'), {
      registration: async () => 1,
      directoryReady: () => true, socketsReady: () => true,
      showApproval: async () => false,
      runtimeEndpoint: 'protected-desktop-control',
    });
    await assert.rejects(host.prepare(names), new RegExp(reasonCode));
    assert.equal(calls, 1);
  }
});

test('a running installation is not reregistered and uninstall errors propagate', async () => {
  const operations: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {}, invoke: async () => ({ running: true }) }, {
    registration: async (operation) => { operations.push(operation); return 1; },
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  await host.prepare(names);
  assert.deepEqual(operations, ['status', 'directory-status']);
  await assert.rejects(host.unregister(), /could not be unregistered/);
});

test('a Runtime that refused its stored data lets Home continue to recovery instead of failing start', async () => {
  const commands: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {},
    invoke: async (command) => {
      commands.push(command);
      return { running: false, lastError: 'runtime-stored-data-unsupported' };
    },
  }, {
    registration: async () => 1,
    directoryReady: () => true, socketsReady: () => true,
    showApproval: async () => { throw new Error('already approved'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'maintenance');
  assert.deepEqual(commands, ['start']);
});

test('an unknown startup failure leaves the same owner available for an explicit retry', async () => {
  let failed = true;
  const host = createDesktopMacOSRuntimeServiceHost({ stop: async () => {}, invoke: async () => {
    if (failed) throw new Error('unclassified storage error');
    return { running: true };
  } }, { registration: async () => 1, directoryReady: () => true, socketsReady: () => true, showApproval: async () => false, runtimeEndpoint: 'protected-desktop-control' });
  await assert.rejects(host.prepare(names), /unclassified storage error/);
  failed = false;
  assert.equal(await host.prepare(names), 'ready');
});


test('product quit stops the registered service without unregistering it and propagates stop failure', async () => {
  const calls: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({
    invoke: async () => { calls.push('start'); return { running: true }; },
    stop: async () => { calls.push('stop'); throw new Error('runtime-service-unavailable'); },
  }, {
    registration: async (operation) => { calls.push(operation); return 1; },
    directoryReady: () => true, socketsReady: () => true, showApproval: async () => false, runtimeEndpoint: 'protected-desktop-control',
  });
  await host.prepare(names);
  calls.length = 0;
  await assert.rejects(host.stop(), /runtime-service-unavailable/);
  assert.deepEqual(calls, ['stop']);
});

test('after reboot the directory job must publish its directory before launchd can repair the Runtime sockets', async () => {
  let directory = false;
  let sockets = false;
  const operations: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({
    stop: async () => {},
    invoke: async () => {
      assert.equal(sockets, true);
      return { running: true };
    },
  }, {
    registration: async (operation) => {
      operations.push(operation);
      if (operation === 'directory-register') setImmediate(() => { directory = true; });
      if (operation === 'register') {
        assert.equal(directory, true);
        sockets = true;
      }
      return operation.endsWith('unregister') ? 0 : 1;
    },
    directoryReady: () => directory,
    socketsReady: () => sockets,
    showApproval: async () => { throw new Error('already approved'); },
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'ready');
  assert.deepEqual(operations, [
    'status', 'directory-status', 'directory-unregister', 'directory-register', 'unregister', 'register',
  ]);
  operations.length = 0;
  assert.equal(await host.prepare(names), 'ready');
  assert.deepEqual(operations, ['status', 'directory-status']);
});

test('a pending directory approval never starts Runtime or reports it ready', async () => {
  const operations: string[] = [];
  const host = createDesktopMacOSRuntimeServiceHost({
    stop: async () => { throw new Error('nothing was started'); },
    invoke: async () => { throw new Error('directory approval required'); },
  }, {
    registration: async (operation) => {
      operations.push(operation);
      return operation === 'directory-status' ? 2 : 1;
    },
    directoryReady: () => false,
    socketsReady: () => false,
    showApproval: async () => true,
    runtimeEndpoint: 'protected-desktop-control',
  });
  assert.equal(await host.prepare(names), 'approval-pending');
  await host.stop();
  assert.deepEqual(operations, ['status', 'directory-status', 'open-settings']);
});

test('a registered helper without a valid directory blocks launch and leaves the install repairable', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const host = createDesktopMacOSRuntimeServiceHost({
    stop: async () => {},
    invoke: async () => { throw new Error('must not enter Runtime'); },
  }, {
    registration: async (operation) => {
      if (operation === 'status' || operation === 'directory-status') return 0;
      if (operation === 'directory-register') return 1;
      throw new Error('unexpected ' + operation);
    },
    directoryReady: () => { t.mock.timers.tick(6000); return false; },
    socketsReady: () => false,
    showApproval: async () => false,
    runtimeEndpoint: 'protected-desktop-control',
  });
  await assert.rejects(host.prepare(names), /runtime-service-repair-required/);
});

test('uninstall requires both SMAppService removals even when only the directory job remains', async () => {
  for (const directoryStatus of [0, 1]) {
    const operations: string[] = [];
    const host = createDesktopMacOSRuntimeServiceHost({
      stop: async () => {},
      invoke: async () => { throw new Error('uninstall must not start Runtime'); },
    }, {
      registration: async (operation) => {
        operations.push(operation);
        return operation === 'unregister' ? 0 : directoryStatus;
      },
      directoryReady: () => false,
      socketsReady: () => false,
      showApproval: async () => false,
      runtimeEndpoint: 'protected-desktop-control',
    });
    if (directoryStatus === 0) await host.unregister();
    else await assert.rejects(host.unregister(), /could not be unregistered/);
    assert.deepEqual(operations, ['unregister', 'directory-unregister']);
  }
});
