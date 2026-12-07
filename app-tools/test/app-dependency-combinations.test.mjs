import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCompatibleLockedDependencies, resolveDependencyCombination } from '../lib/app-dependency-combinations.mjs';

const versions={sdkVersion:'^0.18.1',kitVersion:'^0.15.3'};
const app=(sdk,kit)=>({dependencies:{'@nimiplatform/sdk':sdk,'@nimiplatform/kit':kit}});

test('SDK rc.14 / Kit rc.23 scaffolds preserve the published rc.13 / rc.22 pair on sync', () => {
  const candidate = { sdkVersion: '^0.24.0-rc.14', kitVersion: '^0.24.0-rc.23' };
  assert.deepEqual(resolveDependencyCombination({}, candidate), { ...candidate, source: 'default' });
  for (const [sdkVersion, kitVersion] of [['^0.24.0-rc.13', '^0.24.0-rc.22'], ['0.24.0-rc.13', '0.24.0-rc.22']]) {
    assert.deepEqual(resolveDependencyCombination(app(sdkVersion, kitVersion), candidate), {
      sdkVersion, kitVersion, source: 'existing',
    });
  }
  assert.throws(() => resolveDependencyCombination(app('0.24.0-rc.13', '0.24.0-rc.23'), candidate),
    /Unsupported SDK\/Kit combination/);
});

test('Kit rc.22 scaffolds preserve the published rc.21 pair on sync', () => {
  const candidate = { sdkVersion: '^0.24.0-rc.13', kitVersion: '^0.24.0-rc.22' };
  assert.deepEqual(resolveDependencyCombination({}, candidate), { ...candidate, source: 'default' });
  for (const kitVersion of ['^0.24.0-rc.21', '0.24.0-rc.21']) {
    assert.deepEqual(resolveDependencyCombination(app(candidate.sdkVersion, kitVersion), candidate), {
      sdkVersion: candidate.sdkVersion, kitVersion, source: 'existing',
    });
  }
  assert.throws(() => resolveDependencyCombination(app('0.24.0-rc.11', '0.24.0-rc.21'), candidate),
    /Unsupported SDK\/Kit combination/);
});

test('independent Agent work and Integration pair is preserved without changing fresh scaffold defaults',()=>{
  assert.deepEqual(resolveDependencyCombination(app('^0.19.0','^0.16.0'),versions),{
    sdkVersion:'^0.19.0',kitVersion:'^0.16.0',source:'existing',
  });
  assert.equal(resolveDependencyCombination({},versions).sdkVersion,'^0.18.1');
  assert.equal(resolveDependencyCombination(app('^0.18.1','^0.15.3'),versions).source,'default');
});
test('mixing one new package with the old carrier still fails before scaffold writes',()=>{
  assert.deepEqual(resolveDependencyCombination(app('^0.20.0','^0.17.0'),versions),{sdkVersion:'^0.20.0',kitVersion:'^0.17.0',source:'existing'});
  assert.throws(()=>resolveDependencyCombination(app('^0.20.0','^0.16.0'),versions),/Unsupported SDK\/Kit combination/);
  assert.throws(()=>resolveDependencyCombination(app('^0.19.0','^0.15.3'),versions),/Unsupported SDK\/Kit combination/);
  assert.throws(()=>resolveDependencyCombination(app('^0.18.1','^0.16.0'),versions),/Unsupported SDK\/Kit combination/);
});

test('production Beta defaults preserve the published D2 combination for existing projects',()=>{
  const production={sdkVersion:'^0.21.0',kitVersion:'^0.19.0'};
  assert.equal(resolveDependencyCombination({},production).kitVersion,'^0.19.0');
  assert.equal(resolveDependencyCombination(app('^0.21.0','^0.19.0'),production).source,'default');
  assert.deepEqual(resolveDependencyCombination(app('^0.21.0','^0.18.1'),production),{
    sdkVersion:'^0.21.0',kitVersion:'^0.18.1',source:'existing',
  });
});

test('Kit 0.20 defaults preserve existing production Apps until an explicit minor upgrade',()=>{
  const current={sdkVersion:'^0.21.0',kitVersion:'^0.20.0'};
  assert.equal(resolveDependencyCombination({},current).kitVersion,'^0.20.0');
  assert.equal(resolveDependencyCombination(app('^0.21.0','^0.20.0'),current).source,'default');
  assert.deepEqual(resolveDependencyCombination(app('^0.21.0','^0.19.0'),current),{
    sdkVersion:'^0.21.0',kitVersion:'^0.19.0',source:'existing',
  });
  assert.equal(resolveDependencyCombination(app('^0.21.0','^0.18.1'),current).kitVersion,'^0.18.1');
  assert.throws(()=>resolveDependencyCombination(app('^0.20.0','^0.20.0'),current),/Unsupported SDK\/Kit combination/);
});

test('0.22 defaults retain the published 0.21 pair and reject a partial upgrade', () => {
  const current = { sdkVersion: '^0.22.0', kitVersion: '^0.22.0' };
  assert.equal(resolveDependencyCombination({}, current).kitVersion, '^0.22.0');
  assert.deepEqual(resolveDependencyCombination(app('^0.21.0', '^0.21.0'), current), {
    sdkVersion: '^0.21.0', kitVersion: '^0.21.0', source: 'existing',
  });
  assert.throws(() => resolveDependencyCombination(app('^0.22.0', '^0.21.0'), current), /Unsupported SDK\/Kit combination/);
  assert.throws(() => resolveDependencyCombination(app('^0.21.0', '^0.22.0'), current), /Unsupported SDK\/Kit combination/);
});

test('equivalent or narrower selections keep the App declarations and the matching native contract', () => {
  for (const [sdk, kit] of [['~0.22.2', '~0.22.1'], ['0.22.2', '0.22.1'], ['>=0.22.2 <0.23', '^0.22.1']]) {
    assert.deepEqual(resolveDependencyCombination(app(sdk, kit), versions), {
      sdkVersion: sdk, kitVersion: kit, source: 'existing',
    });
  }
  for (const [sdk, kit] of [['>=0.22.2', '~0.22.1'], ['latest', '^0.22.1'], ['^0.22.2', 'workspace:*'], ['^0.22.2', undefined], ['^0.22.2', '^0.22.0']]) {
    assert.throws(() => resolveDependencyCombination(app(sdk, kit), versions), /Unsupported SDK\/Kit combination/);
  }
});

test('declarative compatibility rules admit unlisted compatible RC pairs while enforcing static and dynamic floors', () => {
  const current = { sdkVersion: '^0.24.0-rc.20', kitVersion: '^0.24.0-rc.32' };
  for (const [sdkVersion, kitVersion] of [
    ['^0.24.0-rc.19', '^0.24.0-rc.31'],
    ['0.24.0-rc.19', '0.24.0-rc.31'],
    ['^0.24.0-rc.17', '^0.24.0-rc.30'],
    ['^0.24.0-rc.18', '^0.24.0-rc.30'],
    ['^0.24.0-rc.2', '^0.24.0-rc.1'],
  ]) {
    assert.deepEqual(resolveDependencyCombination(app(sdkVersion, kitVersion), current), {
      sdkVersion, kitVersion, source: 'existing',
    });
  }
  assert.deepEqual(resolveDependencyCombination(app('0.24.0-rc.20', '0.24.0-rc.32'), current), {
    sdkVersion: '0.24.0-rc.20', kitVersion: '0.24.0-rc.32', source: 'default',
  });
  assert.deepEqual(resolveDependencyCombination(app('^0.24.0', '^0.24.0'), current), {
    sdkVersion: '^0.24.0', kitVersion: '^0.24.0', source: 'default',
  });
  for (const [sdk, kit] of [
    ['^0.24.0-rc.19', '^0.24.0-rc.32'],
    ['0.24.0-rc.16', '0.24.0-rc.30'],
    ['^0.24.0-rc.15', '^0.24.0-rc.28'],
    ['^0.24.0-rc.1', '^0.24.0-rc.1'],
    ['>=0.24.0-rc.19', '^0.24.0-rc.31'],
    ['*', '^0.24.0-rc.31'],
    ['', '^0.24.0-rc.31'],
  ]) {
    assert.throws(() => resolveDependencyCombination(app(sdk, kit), current), /Unsupported SDK\/Kit combination/);
  }
  const ga = { sdkVersion: '^0.24.0', kitVersion: '^0.24.0' };
  assert.throws(() => resolveDependencyCombination(app('^0.24.0-rc.20', '^0.24.0'), ga), /Unsupported SDK\/Kit combination/);
  const zeroTwentyTwo = { sdkVersion: '^0.22.0', kitVersion: '^0.22.0' };
  assert.throws(() => resolveDependencyCombination(app('^0.22.2', '^0.22.0'), zeroTwentyTwo), /Unsupported SDK\/Kit combination/);
  for (const [sdk, kit] of [['0.22.0', '0.22.1'], ['^0.22.0', '^0.22.1']]) {
    assert.throws(() => resolveDependencyCombination(app(sdk, kit), current), /Unsupported SDK\/Kit combination/);
    assert.throws(() => resolveDependencyCombination(app(sdk, kit), zeroTwentyTwo), /Unsupported SDK\/Kit combination/);
  }
  for (const [sdkVersion, kitVersion] of [
    ['0.22.0', '0.22.0'],
    ['0.22.1', '0.22.0'],
    ['0.22.1', '0.22.1'],
    ['0.22.2', '0.22.1'],
  ]) {
    assert.deepEqual(resolveDependencyCombination(app(sdkVersion, kitVersion), current), {
      sdkVersion, kitVersion, source: 'existing',
    });
    assert.deepEqual(resolveDependencyCombination(app(sdkVersion, kitVersion), zeroTwentyTwo), {
      sdkVersion, kitVersion, source: 'default',
    });
  }
  const future = { sdkVersion: '^0.25.0', kitVersion: '^0.25.0' };
  assert.deepEqual(resolveDependencyCombination(app('0.25.0', '~0.25.0'), future), {
    sdkVersion: '0.25.0', kitVersion: '~0.25.0', source: 'default',
  });
  assert.throws(() => resolveDependencyCombination(app('>=0.25.0', '^0.25.0'), future), /Unsupported SDK\/Kit combination/);
});

test('compatibility rules reject strict lower bounds, disjunctive ranges, and mismatched RC/GA Kit floors', () => {
  const current = { sdkVersion: '^0.24.0-rc.20', kitVersion: '^0.24.0-rc.32' };
  const ga = { sdkVersion: '^0.24.0', kitVersion: '^0.24.0' };
  for (const [sdk, kit, targetVersions] of [
    // Strict > comparators must not bypass static or fallback floors via synthesized minVersion.
    ['0.24.0-rc.2', '>0.24.0-rc.10 <0.25.0-0', current],
    ['0.24.0-rc.19', '>0.24.0-rc.31 <0.24.0', current],
    ['>0.24.0-rc.19 <0.25.0-0', '0.24.0-rc.31', current],
    // Disjunctive || ranges must not bypass floors via a lower branch.
    ['0.22.0 || 0.22.2', '0.22.0', current],
    ['0.24.0-rc.2 || 0.24.0-rc.20', '0.24.0-rc.1', current],
    ['0.24.0-rc.2', '0.24.0-rc.1 || 0.24.0-rc.32', current],
    // Symmetric kitFloorsBySdk and fallback Kit floor enforcement for 0.24.0-rc and GA.
    ['^0.24.0-rc.20', '^0.24.0-rc.1', current],
    ['^0.24.0-rc.20', '^0.24.0-rc.31', current],
    ['^0.24.0-rc.17', '^0.24.0-rc.28', current],
    [undefined, '^0.24.0-rc.1', current],
    ['workspace:*', '^0.24.0-rc.1', current],
    ['^0.24.0', '^0.24.0-rc.1', ga],
    ['^0.24.0', '^0.24.0-rc.32', ga],
  ]) {
    assert.throws(
      () => resolveDependencyCombination(app(sdk, kit), targetVersions),
      /Unsupported SDK\/Kit combination/,
      `expected rejection for sdk=${String(sdk)} kit=${String(kit)}`,
    );
  }
});

test('assertCompatibleLockedDependencies enforces declarative compatibility floors on actual locked versions', () => {
  const current = { sdkVersion: '^0.24.0-rc.20', kitVersion: '^0.24.0-rc.32' };
  for (const [sdk, kit] of [
    ['0.24.0-rc.2', '0.24.0-rc.1'],
    ['0.24.0-rc.17', '0.24.0-rc.30'],
    ['0.24.0-rc.20', '0.24.0-rc.32'],
    ['0.24.0-rc.21', '0.24.0-rc.32'],
    ['0.22.1', '0.22.1'],
  ]) {
    assert.deepEqual(assertCompatibleLockedDependencies(sdk, kit, current), {
      sdkVersion: sdk,
      kitVersion: kit,
    });
  }
  for (const [sdk, kit] of [
    ['0.24.0-rc.2', '0.24.0-rc.30'],
    ['0.24.0-rc.16', '0.24.0-rc.30'],
    ['0.24.0-rc.17', '0.24.0-rc.1'],
    ['0.24.0-rc.19', '0.24.0-rc.32'],
    ['0.22.0', '0.22.1'],
    ['0.22.2', '0.22.0'],
    ['', '0.24.0-rc.32'],
  ]) {
    assert.throws(
      () => assertCompatibleLockedDependencies(sdk, kit, current),
      /Unsupported locked SDK\/Kit combination/,
      `expected locked rejection for sdk=${sdk} kit=${kit}`,
    );
  }
});
