import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { unregisterDesktopMacOSRuntimeServices } from '../src-electron/macos-runtime-service.js';

import {
  desktopBootstrapFailureCode,
  desktopBootstrapFailureMessage,
  resolveDesktopBootstrapFailurePresentation,
} from '../src-electron/desktop-bootstrap-failure.js';
import {
  DesktopSourceRuntimeUnavailableError,
  sourceRuntimeBootstrapFailureMessage,
} from '../src-electron/source-runtime-bootstrap.js';

const mainSource = await readFile(new URL('../src-electron/main.ts', import.meta.url), 'utf8');
const mainTree = ts.createSourceFile('main.ts', mainSource, ts.ScriptTarget.Latest, true);

function transpileMainFunctions(...names: string[]): string {
  const declarations = names.map((name) => {
    const declaration = mainTree.statements.find((statement) => (
      ts.isFunctionDeclaration(statement) && statement.name?.text === name
    ));
    assert.ok(declaration, `missing production function ${name}`);
    return declaration.getText(mainTree);
  });
  const sourceText = declarations.join('\n').replaceAll('import.meta.url', JSON.stringify('file:///mock/main.js'));
  return ts.transpileModule(sourceText, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
}

test('the packaged Mac removal command exits without opening the Home profile or Runtime', async () => {
  const code = transpileMainFunctions('startDesktopElectron');
  for (const failure of ['none', 'unregister', 'directory-unregister', 'native-error']) {
    const events: string[] = [];
    let ready!: () => void;
    const whenReady = new Promise<void>((resolve) => { ready = resolve; });
    let exit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => { exit = resolve; });
    const start = runInNewContext(`${code}\nstartDesktopElectron`, {
      app: {
        isPackaged: true,
        whenReady: () => { events.push('ready'); return whenReady; },
        requestSingleInstanceLock: () => { throw new Error('uninstall cannot claim Home'); },
      },
      process: { platform: 'darwin', argv: ['Nimi', '--unregister-runtime-service'] },
      ELECTRON_DEVELOPMENT_BUILD: false,
      configureDesktopHomeHostProfile: () => { throw new Error('profile reads wake Runtime'); },
      bootstrapDesktopElectronHost: () => { throw new Error('unexpected Home bootstrap'); },
      unregisterDesktopMacOSRuntimeServices,
      macOSRuntimeRegistration: async (operation: string) => {
        events.push(operation);
        if (failure === 'native-error') throw new Error('runtime-service-unavailable');
        return failure === operation ? 1 : 0;
      },
      desktopFinalExit: { exit },
      desktopBootstrapFailureCode,
      writeDesktopStderr: () => events.push('reported'),
    }) as () => Promise<void>;
    await start();
    assert.deepEqual(events, ['ready']);
    ready();
    assert.equal(await exited, failure === 'none' ? 0 : 1);
    assert.deepEqual(events, [
      'ready', 'unregister',
      ...(failure === 'none' || failure === 'directory-unregister' ? ['directory-unregister'] : []),
      ...(failure === 'none' ? [] : ['reported']),
    ]);
  }
});

test('ordinary Home, development and Windows retain single-instance and profile preflight', async () => {
  const code = transpileMainFunctions('startDesktopElectron');
  for (const [platform, isPackaged, development, flag] of [
    ['darwin', true, false, false],
    ['darwin', false, false, true],
    ['darwin', true, true, true],
    ['win32', true, false, true],
  ] as const) {
    const events: string[] = [];
    const start = runInNewContext(`${code}\nstartDesktopElectron`, {
      app: { isPackaged, requestSingleInstanceLock: () => { events.push('lock'); return true; } },
      process: { platform, argv: flag ? ['Nimi', '--unregister-runtime-service'] : ['Nimi'] },
      ELECTRON_DEVELOPMENT_BUILD: development,
      configureDesktopHomeHostProfile: async () => { events.push('profile'); return false; },
      desktopFinalExit: { exit: (status: number) => events.push('exit-' + status) },
    }) as () => Promise<void>;
    await start();
    assert.deepEqual(events, ['lock', 'profile', 'exit-1']);
  }
});

function loadBootstrapHostCatchFixture(options: {
  readonly sourcePerUserRuntimeD2: boolean;
  readonly bootstrapError?: unknown;
}) {
  const stderr: string[] = [];
  const dialogs: Array<{ readonly title: string; readonly message: string }> = [];
  const exits: number[] = [];
  let shutdownCalled = 0;

  const code = transpileMainFunctions('bootstrapDesktopElectronHost', 'normalizeText');

  const state: Record<string, unknown> = {
    DesktopSourceRuntimeUnavailableError,
    sourceRuntimeBootstrapFailureMessage,
    desktopBootstrapFailureCode,
    desktopBootstrapFailureMessage,
    resolveDesktopBootstrapFailurePresentation,
    SOURCE_PER_USER_RUNTIME_D2: options.sourcePerUserRuntimeD2,
    app: {
      whenReady: async () => {
        if (options.bootstrapError !== undefined) {
          throw options.bootstrapError;
        }
      },
      getPath: () => '/tmp/unused',
      getLocale: () => 'en-US',
      isPackaged: false,
      on: () => undefined,
    },
    desktopShutdown: {
      shutdownBeforeQuit: async () => {
        shutdownCalled += 1;
      },
    },
    writeDesktopStderr: (line: string) => {
      stderr.push(line);
    },
    dialog: {
      showErrorBox: (title: string, message: string) => {
        dialogs.push({ title, message });
      },
    },
    desktopFinalExit: {
      exit: (codeValue: number) => {
        exits.push(codeValue);
      },
    },
    process: {
      platform: 'darwin',
      arch: 'arm64',
      env: {},
    },
  };

  const runner = runInNewContext(
    `${code}\n({ bootstrapDesktopElectronHost });`,
    state,
  ) as { bootstrapDesktopElectronHost(): Promise<void> };

  return {
    run: () => runner.bootstrapDesktopElectronHost(),
    stderr,
    dialogs,
    exits,
    shutdownCalled: () => shutdownCalled,
  };
}

test('Source Runtime unavailable message is gated strictly on DesktopSourceRuntimeUnavailableError', () => {
  const sourceError = new DesktopSourceRuntimeUnavailableError(
    Object.assign(new Error('runtime-service-unavailable'), {
      reasonCode: 'runtime-service-unavailable',
    }),
  );
  const sourceReport = resolveDesktopBootstrapFailurePresentation(sourceError, {
    sourcePerUserRuntimeD2: true,
  });
  assert.equal(sourceReport.isSourceRuntimeUnavailable, true);
  assert.equal(sourceReport.failureCode, 'source-local-development-runtime-unavailable');
  assert.match(sourceReport.failureMessage, /Source Runtime connection failed \(runtime-service-unavailable\)/u);
  assert.ok(sourceReport.dialog);
  assert.match(sourceReport.dialog.message, /Source Runtime connection failed \(runtime-service-unavailable\)/u);
  assert.match(sourceReport.dialog.message, /pnpm dev:runtime/u);

  const nonRuntimeError = new Error('Local companion catalog failed to initialize.');
  const nonRuntimeReport = resolveDesktopBootstrapFailurePresentation(nonRuntimeError, {
    sourcePerUserRuntimeD2: true,
  });
  assert.equal(nonRuntimeReport.isSourceRuntimeUnavailable, false);
  assert.equal(nonRuntimeReport.failureCode, 'desktop-bootstrap-failed');
  assert.equal(nonRuntimeReport.failureMessage, 'Local companion catalog failed to initialize.');
  assert.ok(nonRuntimeReport.dialog);
  assert.doesNotMatch(nonRuntimeReport.dialog.message, /Source Runtime connection failed/u);
  assert.match(nonRuntimeReport.dialog.message, /Local companion catalog failed to initialize\./u);
  assert.ok(
    nonRuntimeReport.stderrLines.some((line) => line.includes('Local companion catalog failed to initialize.')),
  );
});

test('bootstrapDesktopElectronHost catch path keeps the correct failure dialog for dev:desktop', async () => {
  const runtimeUnavailable = new DesktopSourceRuntimeUnavailableError(
    Object.assign(new Error('runtime-service-unavailable'), {
      reasonCode: 'runtime-service-unavailable',
    }),
  );
  const desktopRuntimeFailureFixture = loadBootstrapHostCatchFixture({
    sourcePerUserRuntimeD2: true,
    bootstrapError: runtimeUnavailable,
  });
  await desktopRuntimeFailureFixture.run();
  assert.equal(desktopRuntimeFailureFixture.dialogs.length, 1);
  assert.match(desktopRuntimeFailureFixture.dialogs[0]!.message, /Source Runtime connection failed/u);
  assert.deepEqual(desktopRuntimeFailureFixture.exits, [1]);

  const otherDesktopFailureFixture = loadBootstrapHostCatchFixture({
    sourcePerUserRuntimeD2: true,
    bootstrapError: new Error('Unexpected local host startup error.'),
  });
  await otherDesktopFailureFixture.run();
  assert.equal(otherDesktopFailureFixture.dialogs.length, 1);
  assert.doesNotMatch(otherDesktopFailureFixture.dialogs[0]!.message, /Source Runtime connection failed/u);
  assert.match(otherDesktopFailureFixture.dialogs[0]!.message, /Unexpected local host startup error\./u);
  assert.deepEqual(otherDesktopFailureFixture.exits, [1]);
});

test('packaged production error dialog remains intact', () => {
  const error = new Error('Native carrier signature check failed.');

  const packagedReport = resolveDesktopBootstrapFailurePresentation(error, {
    sourcePerUserRuntimeD2: false,
  });
  assert.ok(packagedReport.dialog);
  assert.equal(
    packagedReport.dialog.message,
    'The verified Desktop carrier could not be initialized. Repair the Nimi installation and try again.',
  );
  assert.ok(
    packagedReport.stderrLines.some((line) => line.includes('Native carrier signature check failed.')),
  );
});

test('main.ts wires the host locale store', () => {
  assert.match(mainSource, /desktopHostLocaleStore = createDesktopHostLocaleStore\(/u);
  assert.match(mainSource, /systemEntryLocale = await desktopHostLocaleStore\.initialize\(app\.getLocale\(\)\)/u);
  assert.match(mainSource, /await desktopHostLocaleStore\?\.sync\(nextLocale\)/u);
});
