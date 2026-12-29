import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserProfileDto } from '../core-generated/realm-typed-client';
import { createRealmFetchTransport, Realm } from './index';
import { isNimiError, ReasonCode } from '../types';

const USER_PROFILE_FIXTURE = {
  createdAt: '2026-06-05T00:00:00.000Z',
  displayName: 'User One',
  handle: 'user-one',
  id: 'user-1',
} satisfies UserProfileDto;

test('Realm 429 errors expose only a valid Retry-After delay from the HTTP header', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1) });
  for (const [header, expected] of [
    ['12', 12_000], ['0', 0], ['Tue, 01 Dec 2026 00:00:05 GMT', 5000], ['-1', undefined], [null, undefined],
  ] as const) {
    const transport = createRealmFetchTransport({ baseUrl: 'https://realm.test', fetch: async () =>
      Response.json({ reasonCode: 'AUTH_RATE_LIMITED', retryAfterMs: 1 }, {
        status: 429, headers: header === null ? {} : { 'retry-after': header },
      }),
    });
    await assert.rejects(transport.unary({ methodId: 'getRuntimeConnection', body: { path: { connectionId: 'attempt' } } }), error => {
      assert.ok(isNimiError(error));
      assert.equal(error.reasonCode, 'AUTH_RATE_LIMITED');
      assert.equal(error.details?.retryAfterMs, expected);
      return true;
    });
  }
});

test('settings reject invalid partial updates before transport and preserve read-only values', async () => {
  const writes: unknown[] = [];
  const stored = { accountVisibility: 'PRIVATE', mentionVisibility: 'FRIENDS', showSensitiveContent: true, nsfwChatEnabled: false };
  const realm = new Realm({ transport: createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async (_, options) => {
      if (options?.method === 'PATCH') writes.push(JSON.parse(String(options.body)));
      return Response.json(stored);
    },
  }) });
  for (const name of ['profileVisibility', 'socialVisibility', 'dmVisibility', 'friendListVisibility',
    'onlineStatusVisibility', 'friendRequestVisibility', 'presenceStatus', ...Object.keys(stored), 'unknownSetting']) {
    await assert.rejects(realm.account.updateMySettings({
      path: {}, body: { presenceText: 'must not be sent', [name]: null },
    }), { reasonCode: 'SDK_INVALID_INPUT' });
  }
  assert.deepEqual(writes, []);
  const clear = { presenceText: null, presenceEmoji: null, profileVisibility: 'PRIVATE' as const, presenceStatus: 'online' as const };
  assert.deepEqual(await realm.generated.updateMySettings({ path: {}, body: clear }), stored);
  assert.deepEqual(writes, [clear]);
});

test('world lists preserve explicit read-only access and reject an omitted edit decision', async () => {
  const world = {
    id: 'world-1', schemaVersion: '1', contentRevision: 1, contentHash: 'a'.repeat(64),
    origin: { kind: 'manual' }, visibility: 'public', lorebookDeclaration: null,
    createdAt: '2026-08-06T00:00:00Z', updatedAt: '2026-08-06T00:00:00Z',
    core: {
      identity: { name: 'Harbor', summary: 'A coastal world.' }, presentation: {},
      ontology: { entityKinds: [], relationshipTypes: [] }, timeModel: { mode: 'static', label: null },
      timeline: { events: [] }, entities: [], relationships: [], systems: [], scenes: [],
      assets: { resourceRefs: [], intents: [] }, authoring: { source: 'manual' },
    },
  };
  const list = (item: unknown) => new Realm({ transport: createRealmFetchTransport({
    baseUrl: 'https://realm.test', fetch: async () => Response.json([item]),
  }) }).generated.worldCoreControllerListWorldCores({ path: {} });
  assert.equal((await list({ ...world, canEdit: false }))[0]?.canEdit, false);
  await assert.rejects(list(world), { reasonCode: 'SDK_REALM_RESPONSE_DECODE_FAILED' });
});

test('direct uploads refuse retired metadata before sending a request', async () => {
  let sent = 0;
  const realm = new Realm({transport:createRealmFetchTransport({baseUrl:'https://realm.test',
    fetch: async () => { sent++; throw Error('unexpected upload'); },
  })});
  const intent = {destination:{kind:'profile',objectId:'owner',purpose:'avatar'},requestId:'receipt',hashSha256:'b'.repeat(64),sizeBytes:23,mimeType:'image/png'};
  for (const field of ['metadata','title','sourceJobId','traceId','expectedPublicationGeneration']) {
    await assert.rejects(realm.generated.createImageDirectUpload({path:{},body:{...intent,[field]:1} as never}), {reasonCode:'SDK_INVALID_INPUT'});
  }
  assert.equal(sent, 0);
});

test('browser 2FA admits its declared 204 while an empty token response on 200 still fails', async () => {
  const verify = (response: Response) => new Realm({ transport: createRealmFetchTransport({
    baseUrl: 'https://realm.test', fetch: async () => response,
  }) }).auth.verify2Fa({ path: {}, headers: { 'x-nimi-auth-response': 'browser-session' }, body: { tempToken: 'challenge', code: '123456' } });
  assert.equal(await verify(new Response(null, { status: 204 })), undefined);
  await assert.rejects(verify(Response.json({}, { status: 200 })), { reasonCode: 'SDK_REALM_RESPONSE_DECODE_FAILED' });
});

test('Realm fetch transport maps generated operation requests to HTTP fetch', async () => {
  const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test/',
    headers: { 'x-sdk': 'vnext' },
    fetch: async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify(USER_PROFILE_FIXTURE), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-trace-id': 'trace-1' },
      });
    },
  });
  const realm = new Realm({ transport });

  const profile = await realm.generated.getUser({
    path: { id: 'user 1' },
  }, {
    metadata: { 'x-request': 'request-1' },
  });

  assert.equal(profile.id, 'user-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://realm.test/api/human/accounts/user%201');
  assert.equal(calls[0]!.init.method, 'GET');
  assert.equal((calls[0]!.init.headers as Headers).get('x-sdk'), 'vnext');
  assert.equal((calls[0]!.init.headers as Headers).get('x-request'), 'request-1');
  assert.equal(calls[0]!.init.body, undefined);
});

test('Realm fetch transport expands query and JSON body request fields', async () => {
  const calls: Array<{ readonly url: string; readonly init: RequestInit }> = [];
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  await transport.unary({
    methodId: 'updateMe',
    body: {
      path: {},
      query: { worldId: 'world-1', tag: ['a', 'b'] },
      headers: { 'x-profile': 'user-1' },
      body: { displayName: 'Updated' },
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://realm.test/api/human/me?worldId=world-1&tag=a&tag=b');
  assert.equal(calls[0]!.init.method, 'PATCH');
  assert.equal((calls[0]!.init.headers as Headers).get('content-type'), 'application/json');
  assert.equal((calls[0]!.init.headers as Headers).get('x-profile'), 'user-1');
  assert.equal(calls[0]!.init.body, '{"displayName":"Updated"}');
});

test('Realm fetch transport fails closed on HTTP errors and streaming calls', async () => {
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response(JSON.stringify({
      reasonCode: 'REALM_USER_NOT_FOUND',
      actionHint: 'show_not_found',
      message: 'User not found',
      traceId: 'trace-not-found',
    }), { status: 404, headers: { 'content-type': 'application/json' } }),
  });

  await assert.rejects(
    transport.unary({
      methodId: 'getUser',
      body: { path: { id: 'missing' } },
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'REALM_USER_NOT_FOUND');
      assert.equal((error as { actionHint?: string }).actionHint, 'show_not_found');
      assert.equal((error as { traceId?: string }).traceId, 'trace-not-found');
      return true;
    },
  );

  await assert.rejects(
    async () => {
      for await (const _event of transport.serverStream({ methodId: 'getUser', body: {} })) {
        // unreachable
      }
    },
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_FETCH_STREAM_UNSUPPORTED');
      return true;
    },
  );
});

test('Realm fetch transport does not read legacy error aliases', async () => {
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response(JSON.stringify({
      error: 'Legacy error message',
      reason_code: 'LEGACY_REASON',
      code: 'LEGACY_CODE',
      action_hint: 'legacy_action',
      trace_id: 'legacy-trace',
    }), { status: 400, headers: { 'content-type': 'application/json' } }),
  });

  await assert.rejects(
    transport.unary({
      methodId: 'getUser',
      body: { path: { id: 'user-1' } },
    }),
    (error: unknown) => {
      const record = error as {
        readonly message?: string;
        readonly reasonCode?: string;
        readonly actionHint?: string;
        readonly traceId?: string;
      };
      assert.equal(record.message, 'Realm operation getUser failed with HTTP 400.');
      assert.equal(record.reasonCode, ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED);
      assert.equal(record.actionHint, 'inspect_realm_http_response');
      assert.equal(record.traceId, '');
      return true;
    },
  );
});

test('Realm fetch transport maps network fetch failures to Realm unavailable', async () => {
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => {
      throw new TypeError('fetch failed');
    },
  });

  await assert.rejects(
    transport.unary({
      methodId: 'WorldPublicController_listWorldCatalog',
      body: { path: {}, query: {} },
    }),
    (error: unknown) => {
      const record = error as {
        readonly reasonCode?: string;
        readonly source?: string;
        readonly retryable?: boolean;
        readonly details?: { readonly operationId?: string };
      };
      assert.equal(record.reasonCode, ReasonCode.REALM_UNAVAILABLE);
      assert.equal(record.source, 'realm');
      assert.equal(record.retryable, true);
      assert.equal(record.details?.operationId, 'WorldPublicController_listWorldCatalog');
      return true;
    },
  );
});

test('Realm fetch transport fails closed on malformed operation boundaries', async () => {
  const transport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response('not json', { status: 200 }),
  });

  await assert.rejects(
    transport.unary({
      methodId: 'missingOperation',
      body: {},
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_OPERATION_UNKNOWN');
      return true;
    },
  );

  await assert.rejects(
    transport.unary({
      methodId: 'getUser',
      body: { path: {} },
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_PATH_PARAMETER_REQUIRED');
      return true;
    },
  );

  await assert.rejects(
    transport.unary({
      methodId: 'getUser',
      body: { path: { id: 'user-1' } },
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_RESPONSE_DECODE_FAILED');
      return true;
    },
  );
});

test('Realm fetch transport fails closed on non-JSON and empty successful responses', async () => {
  const htmlTransport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response('<html>ok</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  });
  await assert.rejects(
    htmlTransport.unary({
      methodId: 'getUser',
      body: { path: { id: 'user-1' } },
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_RESPONSE_DECODE_FAILED');
      return true;
    },
  );

  const emptyTransport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response('', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  });
  await assert.rejects(
    emptyTransport.unary({
      methodId: 'getUser',
      body: { path: { id: 'user-1' } },
    }),
    (error: unknown) => {
      assert.equal((error as { reasonCode?: string }).reasonCode, 'SDK_REALM_RESPONSE_DECODE_FAILED');
      return true;
    },
  );

  const noContentTransport = createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async () => new Response(null, { status: 204 }),
  });
  assert.deepEqual(
    await noContentTransport.unary({
      methodId: 'unblockUser',
      body: { path: { id: 'user-1' } },
    }),
    {},
  );
});

test('media operations expose only the scoped upload surface in both clients', () => {
  const realm = new Realm({transport:createRealmFetchTransport({baseUrl:'https://realm.test'})});
  for (const client of [realm.resources, realm.generated]) {
    for (const name of ['listResources','getResource','createTextResource','updateResource','deleteResource',
      'inspectPersonaMedia','worldCoreControllerCreateSourceMaterializationPacket']) {
      assert.equal(name in client, false);
    }
    assert.equal(typeof client.getResourceUpload,'function');
  }
});

test('the generated Realm client keeps account conflicts distinct and a same-hash version is mandatory', async () => {
  const calls: unknown[] = [];
  const realm = new Realm({transport: createRealmFetchTransport({baseUrl:'https://realm.test',
    fetch: async (_, init) => {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json(init?.method === 'PUT' ? {code:'persona_version_conflict',message:'version changed'}
        : {reasonCode:'AUTH_ACCOUNT_CONTEXT_CHANGED',message:'account changed'}, { status:409 });
    },
  })});
  await assert.rejects(realm.generated.applyFriendshipAction({path:{id:'target'},body:{action:'accept',relationshipId:'rel'}}),
    {reasonCode:'AUTH_ACCOUNT_CONTEXT_CHANGED', retryable:false});
  const replace = (body: unknown) => realm.worldCore.worldCoreControllerReplacePersonaCharacter({ path: {personaCharacterId:'p'}, body:body as never });
  const persona = { worldId:'w', visibility:'private', profile:{},origin:{kind:'manual'},lorebookDeclaration:{} };
  const baseContentHash = 'a'.repeat(64);
  for (const patch of [{baseContentHash},{baseContentRevision:0}]) {
    await assert.rejects(replace({...persona,...patch}),{reasonCode:'SDK_INVALID_INPUT'});
    await assert.rejects(realm.worldCore.worldCoreControllerCreatePersonaCharacter({ path:{}, body:{...persona,...patch} as never }), {reasonCode:'SDK_INVALID_INPUT'});
  }
  for (const patch of [{baseContentHash:'A'.repeat(64)}, {baseContentHash:'f'.repeat(63)}, {baseContentRevision:1.5},{baseContentRevision:-1}]) {
    await assert.rejects(replace({...persona,baseContentHash,baseContentRevision:1,...patch}), {reasonCode:'SDK_INVALID_INPUT'});
  }
  for (const baseContentRevision of [0, 1]) await assert.rejects(replace({...persona,baseContentHash,baseContentRevision}),
    {reasonCode:'persona_version_conflict', retryable:false});
  assert.deepEqual(calls.slice(1),[0,1].map(baseContentRevision=>({...persona,baseContentHash,baseContentRevision})));
});

test('world replacements require both version fields and transmit revision zero unchanged', async () => {
  const writes: unknown[] = [];
  const { generated } = new Realm({ transport: createRealmFetchTransport({
    baseUrl: 'https://realm.test',
    fetch: async (_, init) => {
      writes.push(JSON.parse(String(init?.body)));
      return Response.json({ message: 'conflict' }, { status: 409 });
    },
  }) });
  const origin = { kind: 'manual' };
  const baseContentHash = 'a'.repeat(64);
  const operations = [
    { input: { origin, core: {}, lorebookDeclaration: {} },
      replace: (body: never) => generated.worldCoreControllerReplaceWorldCore({ path: { worldId: 'w' }, body }) },
    { input: { origin, profile: {}, worldEntityRef: {}, lorebookDeclaration: {} },
      replace: (body: never) => generated.worldCoreControllerReplaceWorldCharacter({ path: { characterId: 'c' }, body }) },
    { input: { origin, core: {}, kind: 'place' },
      replace: (body: never) => generated.worldCoreControllerReplaceWorldEntity({ path: { entityId: 'e' }, body }) },
    { input: { origin, core: {}, type: 'near', sourceEntityId: 'e', targetEntityId: 'f' },
      replace: (body: never) => generated.worldCoreControllerReplaceWorldRelationship({ path: { relationshipId: 'r' }, body }) },
  ];
  for (const { input, replace } of operations) {
    for (const condition of [
      { baseContentRevision: 0 }, { baseContentHash },
      ...[-1, 1.5, '0', null, Number.MAX_SAFE_INTEGER + 1].map(baseContentRevision => ({ baseContentHash, baseContentRevision })),
    ]) {
      await assert.rejects(replace({ ...input, ...condition } as never), { reasonCode: 'SDK_INVALID_INPUT' });
    }
    const valid = { ...input, baseContentHash, baseContentRevision: 0 };
    await assert.rejects(replace(valid as never), { reasonCode: ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED });
    assert.deepEqual(writes.splice(0), [valid]);
  }
});

test('public conflicts keep their original payload and unknown codes remain unclassified', async () => {
  const replies = [
    ['FRIENDSHIP_STATE_CHANGED','FRIENDSHIP_STATE_CHANGED'],
    ['persona_version_conflict',ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED],
    ['UNRECOGNIZED',ReasonCode.SDK_REALM_HTTP_REQUEST_FAILED],
  ];
  for(const [code, reasonCode] of replies){
    const payload = {code,message:'relationship changed'};
    let sent=0;
    const realm = new Realm({transport:createRealmFetchTransport({baseUrl:'https://realm.test',
      fetch:async()=>{sent++;return Response.json(payload,{status:409});},
    })});
    await assert.rejects(realm.generated.applyFriendshipAction({path:{id:'target'},body:{action:'accept',relationshipId:'rel'}}),error=>{
      assert.ok(isNimiError(error));
      assert.equal(error.reasonCode,reasonCode);
      assert.equal(error.retryable,false);
      assert.deepEqual(error.details?.payload,payload);
      return true;
    });
    assert.equal(sent,1);
  }
});
