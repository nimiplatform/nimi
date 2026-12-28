import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import {
  compileFirstPartyProtectedRuntimeProfiles,
  SOURCE_RELATIVE,
} from './lib/first-party-protected-runtime-profile-compiler.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const sourceText = fs.readFileSync(path.join(repoRoot, SOURCE_RELATIVE), 'utf8');

function mutate(mutator) {
  const value = YAML.parse(sourceText);
  mutator(value);
  return YAML.stringify(value);
}

function compile(source = sourceText) {
  return compileFirstPartyProtectedRuntimeProfiles({ repoRoot, sourceText: source });
}

function rejectsMutation(mutator, pattern) {
  assert.throws(() => compile(mutate(mutator)), pattern);
}

test('compiles all protected Runtime profiles and current generated consumers', () => {
  const { model, outputs } = compile();
  const profiles = new Map(model.profiles.map((profile) => [profile.profileId, profile]));
  for (const profileId of [
    'desktop_machine_product_v1',
    'desktop_account_product_v1',
  ]) {
    assert.ok(profiles.get(profileId)?.methods.length > 0, `${profileId} must retain protected Runtime methods`);
  }
  for (const output of outputs.values()) assert.doesNotMatch(output, /bundled_zhiyu_v1|bundled_avatar_v1|nimi\.avatar|avatar-native-host/u);
});

test('carries every video Session operation on the Desktop profile', () => {
  const { model } = compile();
  for (const profileId of ['desktop_account_product_v1']) {
    const methods = new Map(model.profiles.find(profile => profile.profileId === profileId).methods.map(method => [method.methodId, method]));
    for (const operation of ['OpenVideoSession', 'SubmitVideoSessionFrame', 'ReadVideoSessionResult', 'CloseVideoSession']) {
      const methodId = `/nimi.runtime.v1.RuntimeAiVideoSessionService/${operation}`;
      assert.equal(methods.get(methodId)?.kind, 'unary', `${profileId} must carry ${methodId}`);
    }
  }
});

test('carries display requests without granting Home or Zhiyu a receiving session', () => {
  for (const profile of compile().model.profiles.filter(profile => profile.identityClass !== 'machine')) {
    assert.ok(profile.methods.some(method => method.rpc === 'RequestLocalAppDisplay'));
    assert.ok(!profile.methods.some(method => method.rpc === 'ReceiveLocalAppDisplay'));
  }
});

test('admits only the typed Desktop external-AI-host RPC pair on the account profile', () => {
  const { model } = compile();
  const profiles = new Map(model.profiles.map((profile) => [profile.profileId, profile]));
  const accountMethods = new Set(
    profiles.get('desktop_account_product_v1')?.methods.map((method) => method.methodId),
  );
  const machineMethods = new Set(
    profiles.get('desktop_machine_product_v1')?.methods.map((method) => method.methodId),
  );
  for (const methodId of [
    '/nimi.runtime.v1.RuntimeAiService/ExecuteScenario',
    '/nimi.runtime.v1.RuntimeAiService/StreamScenario',
  ]) {
    assert.equal(accountMethods.has(methodId), true, `${methodId} must back the typed Desktop external-AI-host facade`);
    assert.equal(machineMethods.has(methodId), false, `${methodId} must not use the machine product profile`);
  }
  for (const methodId of [
    '/nimi.runtime.v1.RuntimeAiService/SubmitScenarioJob',
    '/nimi.runtime.v1.RuntimeAiService/GetScenarioJob',
    '/nimi.runtime.v1.RuntimeAiService/CancelScenarioJob',
    '/nimi.runtime.v1.RuntimeAiService/SubscribeScenarioJobEvents',
    '/nimi.runtime.v1.RuntimeAiService/GetScenarioArtifacts',
    '/nimi.runtime.v1.RuntimeAiService/ListPresetVoices',
    '/nimi.runtime.v1.RuntimeAiService/ListVoiceAssets',
  ]) {
    assert.equal(accountMethods.has(methodId), false, `${methodId} must remain unreachable from the direct account product profile`);
    assert.equal(machineMethods.has(methodId), false, `${methodId} must not use the machine product profile`);
  }
  for (const methodId of [
    '/nimi.runtime.v1.RuntimeAiService/ExecuteLocalAppScenario',
    '/nimi.runtime.v1.RuntimeAiService/StreamLocalAppTextTurn',
    '/nimi.runtime.v1.RuntimeAiService/SubmitLocalAppScenarioJob',
    '/nimi.runtime.v1.RuntimeAiService/ListLocalAppVoiceAssets',
  ]) {
    assert.equal(accountMethods.has(methodId), true, `${methodId} must remain on the formal App carrier`);
  }
});

test('rejects duplicate and wildcard methods', () => {
  rejectsMutation((value) => value.profiles[0].methods.push({ ...value.profiles[0].methods[0] }), /duplicate method/u);
  rejectsMutation((value) => { value.profiles[0].methods[0].method_id = '/nimi.runtime.v1.RuntimeLocalService/*'; }, /wildcard method id/u);
});

test('rejects unknown fields and RPCs', () => {
  rejectsMutation((value) => { value.profiles[0].unexpected = true; }, /unknown field/u);
  rejectsMutation((value) => { value.profiles[0].methods[0].method_id = '/nimi.runtime.v1.RuntimeLocalService/DoesNotExist'; }, /unknown RPC method/u);
  rejectsMutation((value) => { value.profiles[0].methods[0].method_id = '/nimi.runtime.v1.RuntimeRemoteAccessService/ServeLocalAppTunnel'; }, /unsupported protected RPC shape: .*bidi_stream/u);
});

test('Proto supplies the stream direction while each native profile retains explicit membership', () => {
  const { model } = compile();
  const methods = id => model.profiles.find(p => p.profileId === id).methods;
  const machine = methods('desktop_machine_product_v1');
  const account = methods('desktop_account_product_v1');
  for (const profile of [machine, account]) {
    assert.equal(profile.find(m => m.rpc === 'ListConnectors')?.kind, 'unary');
  }
  assert.equal(machine.find(m => m.rpc === 'ImportSelectedModelFile')?.kind, 'client_stream');
  assert.equal(account.find(m => m.rpc === 'StreamScenario')?.kind, 'server_stream');
  assert.equal(account.find(m => m.rpc === 'RebindLocalAppSession')?.kind, 'unary');
  assert.equal(machine.some(m => m.rpc === 'RebindLocalAppSession'), false);
});

test('rejects malformed required profiles and private capability claims', () => {
  rejectsMutation((value) => { value.profiles[0].identity_class = 'account'; }, /identity_class must be machine/u);
  rejectsMutation((value) => { value.profiles[0].methods[0].capability = 'text.generate'; }, /must not duplicate capability authority/u);
});
