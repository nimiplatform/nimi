import { createAppStore, type AppStoreApi } from '../../src/shell/renderer/app-shell/providers/app-store-factory.js';
import type { RuntimeSetupAccount } from '../../src/shell/renderer/features/runtime-config/runtime-setup-task-store.js';

export function setupAccount(accountId = 'acct-1', realmEnvironmentId = 'realm-test', authorizationRevision = 'revision-1'): RuntimeSetupAccount {
  return { accountId, realmEnvironmentId, authorizationRevision };
}

export function projectSetupAccount(store: AppStoreApi, account: RuntimeSetupAccount, status: 'authenticated' | 'refresh-pending' = 'authenticated') {
  store.getState().applyRuntimeAccountProjection({
    status, sequence: '1', reasonCode: 1, accountReasonCode: 1,
    user: { id: account.accountId, realmEnvironmentId: account.realmEnvironmentId },
    authorizationRevision: account.authorizationRevision,
  });
}

export function createSetupAccountStore(account = setupAccount()) {
  const store = createAppStore();
  projectSetupAccount(store, account);
  return store;
}
