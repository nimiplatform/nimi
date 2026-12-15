import assert from 'node:assert/strict';
import test from 'node:test';
import { createHomeNavigation, openHomeIntegrationPermissions, validateHomeDestination } from '../src/shell/renderer/app-shell/providers/home-navigation.js';

test('message center Back restores its filter while View all starts at all sources', async () => {
  const navigation = createHomeNavigation();
  const filtered = { id: 'notification' as const, messageFilter: 'unread' as const, messageSource: 'realm' };
  await navigation.push(filtered);
  await navigation.push({ id: 'profile', profileId: 'person-a' });
  await navigation.back();
  assert.deepEqual(navigation.getSnapshot().current.destination, filtered);
  await navigation.push({ id: 'notification' });
  assert.deepEqual(navigation.getSnapshot().current.destination, { id: 'notification', messageFilter: 'all' });
  const entry = navigation.getSnapshot().current;
  await navigation.push({ id: 'notification', messageFilter: 'all' });
  assert.equal(navigation.getSnapshot().current, entry, 'View all and the system entry share one default position');
  assert.throws(() => validateHomeDestination({ id: 'home', homeSection: 'center' }));
  assert.throws(() => validateHomeDestination({ id: 'notification', messageFilter: 'completed' }));
  navigation.dispose();
});

test('drawer permission requests reach Integrations without duplicating its history entry', async () => {
  const navigation = createHomeNavigation();
  try {
    await navigation.push({ id: 'explore', search: 'Mars' });
    const origin = navigation.getSnapshot().current;
    const integrations = { id: 'home', homeSection: 'integrations' } as const;
    for (let i = 0; i < 2; i++) {
      await openHomeIntegrationPermissions(navigation);
      assert.deepEqual(navigation.getSnapshot().current.destination, { ...integrations, integrationView: 'all-permissions' });
      await navigation.replace(integrations);
    }
    await navigation.back();
    assert.deepEqual(navigation.getSnapshot().current, origin);
    assert.throws(() => validateHomeDestination({ id: 'home', integrationView: 'all-permissions' }));
    assert.throws(() => validateHomeDestination({ ...integrations, integrationView: 'unknown' }));
  } finally {
    navigation.dispose();
  }
});
