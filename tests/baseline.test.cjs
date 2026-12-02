/* eslint-disable @typescript-eslint/no-require-imports -- Isolated TS module harness with mocked storage/auth. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.join(__dirname, '..');
function loader(mocks = {}) {
  const cache = new Map();
  function load(file) {
    const resolved = path.resolve(root, file);
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const testModule = { exports: {} }; cache.set(resolved, testModule);
    const source = ts.transpileModule(fs.readFileSync(resolved, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    vm.runInNewContext(source, {
      module: testModule, exports: testModule.exports, console: { ...console, error() {} }, Blob, Response,
      TextDecoder, TextEncoder, Uint8Array, Date, setTimeout, process: { env: {} },
      require(name) {
        if (name in mocks) return mocks[name];
        if (name === 'server-only') return {};
        if (name === 'next/server') return { NextResponse: { json: (body, init) => Response.json(body, init) } };
        if (name.startsWith('@/') || name.startsWith('.')) {
          const target = name.startsWith('@/') ? path.join(root, name.slice(2)) : path.resolve(path.dirname(resolved), name);
          const alias = '@/'+path.relative(root, target);
          if (alias in mocks) return mocks[alias];
          return load(fs.existsSync(target + '.ts') ? target + '.ts' : target + '.tsx');
        }
        return require(name);
      },
    }, { filename: file });
    return testModule.exports;
  }
  return load;
}
const pure = loader()('lib/comparison.ts');
test('percentage arithmetic distinguishes zero, missing, decline and flat', () => {
  assert.equal(pure.percentChange(15, 10), 50);
  assert.equal(pure.percentChange(0, 5), -100);
  assert.equal(pure.percentChange(10, 10), 0);
  assert.equal(pure.percentChange(1, 3), -66.7);
  for (const baseline of [0, null, undefined, NaN]) assert.equal(pure.percentChange(10, baseline), null);
});
test('same category filtering and OR domain selection never fall back to all', () => {
  const rows = [{ primaryCategory: 'A' }, { primaryCategory: 'B' }];
  assert.equal(pure.filterListings(rows, 'missing').length, 0);
  assert.equal(pure.filterListings(rows, 'A').length, 1);
  const domains = [{ primaryCategories: ['A', 'B'] }, { primaryCategories: ['C'] }];
  assert.equal(pure.filterDomains(domains, ['A', 'B']).length, 1);
  assert.equal(pure.filterDomains(domains, ['missing']).length, 0);
});
test('rank ties use competition ranking and do not depend on insertion order', () => {
  const ranks = pure.productRanks(['B', 'A', 'C', 'B', 'A'].map(secondaryCategory => ({ secondaryCategory })));
  assert.equal(ranks.get('A'), 1); assert.equal(ranks.get('B'), 1); assert.equal(ranks.get('C'), 3);
});
const chart = loader()('app/dashboard/components/subpages/domain-insights/config.ts');
test('domain comparison uses explicit baseline even for same-period versions', () => {
  const current = [{ reportingPeriodId: '2026-RPT-02', isLive: true }, { reportingPeriodId: '2026-RPT-02', isLive: false }];
  const result = chart.buildTotalDomainChart(current, '2026-RPT-02', {}, [current[0]], 'Same period v1');
  assert.equal(result.count, 2); assert.equal(result.pctChange, 100);
  assert.equal(result.options.series[0].data.join(','), '1,2');
  assert.equal(result.options.series[1].data.join(','), '1,1');
});
test('domain does not infer comparison from current internal history; empty filter keeps zero bar', () => {
  const result = chart.buildTotalDomainChart([{ reportingPeriodId: 'old' }, { reportingPeriodId: 'new' }], 'new');
  assert.equal(result.pctChange, null); assert.equal(result.noPriorData, true);
  const empty = chart.buildTotalDomainChart([], '2026-RPT-02', {}, [], 'baseline');
  assert.equal(empty.options.series[0].data.join(','), '0,0'); assert.equal(empty.pctChange, null);
});
function storageSetup() {
  const objects = new Map(); const failures = new Set(); const writes = [];
  const store = {
    async download(key) {
      if (failures.has(key)) return { error: { message: 'Storage unavailable', statusCode: '500' } };
      return objects.has(key) ? { data: new Blob([objects.get(key)]) } : { error: { message: 'Object not found', statusCode: '404' } };
    },
    async upload(key, blob) { const text = await blob.text(); objects.set(key, text); writes.push(key); return { error: null }; },
  };
  const load = loader({ '@/lib/supabase-admin': { getSupabaseAdmin: () => ({ storage: { from: () => store } }), DATA_BUCKET: 'test' } });
  const releases = load('lib/releases.ts'); const baseline = load('lib/baseline.ts');
  function add(id) {
    objects.set(`releases/${id}/manifest.json`, JSON.stringify({ releaseId: id, reportPeriod: '2026-rp1', displayName: id }));
    objects.set(`releases/${id}/data.json.gz`, require('pako').gzip(JSON.stringify({ domains: [], social_media: [], keyword_stats: [] })));
  }
  add('release-a'); add('release-b');
  return { objects, failures, writes, releases, baseline, load };
}
test('legacy missing pointers, set/clear, audit, and dev/prod isolation', async () => {
  const s = storageSetup();
  assert.equal((await s.releases.readChannel('dev')).baseline, null);
  await s.baseline.setBaseline('dev', 'release-a', 'admin');
  assert.equal((await s.releases.readChannel('dev')).baseline.releaseId, 'release-a');
  assert.equal((await s.releases.readChannel('production')).baseline, null);
  await s.baseline.setBaseline('dev', null, 'admin');
  assert.equal((await s.releases.readChannel('dev')).baseline, null);
  assert.match(s.objects.get('audit/log.jsonl'), /clear_baseline/);
});
test('publish, rollback and concurrent baseline change do not overwrite each other', async () => {
  const s = storageSetup();
  await s.releases.setChannelRelease('dev', 'release-a', 'admin');
  await Promise.all([s.releases.setChannelRelease('dev', 'release-b', 'admin'), s.baseline.setBaseline('dev', 'release-a', 'admin')]);
  s.releases.clearChannelCache('dev');
  let p = await s.releases.readChannel('dev');
  assert.equal(p.current.releaseId, 'release-b'); assert.equal(p.previous.releaseId, 'release-a'); assert.equal(p.baseline.releaseId, 'release-a');
  await s.releases.setChannelRelease('dev', 'release-a', 'admin');
  p = await s.releases.readChannel('dev'); assert.equal(p.baseline.releaseId, 'release-a');
  assert.equal(JSON.parse(s.objects.get('channels/dev.json')).baseline, undefined);
});
test('unknown, mock or unreadable baseline targets cannot mutate pointer', async () => {
  const s = storageSetup();
  for (const id of ['missing', 'mock-data', '../bad']) await assert.rejects(s.baseline.setBaseline('dev', id, 'admin'));
  s.failures.add('releases/release-a/data.json.gz');
  await assert.rejects(s.baseline.setBaseline('dev', 'release-a', 'admin'));
  assert.equal(s.writes.length, 0);
});
test('baseline read failure does not break current channel; payload failure is explicit', async () => {
  const s = storageSetup();
  await s.releases.setChannelRelease('dev', 'release-a', 'admin');
  s.failures.add('channels/dev.baseline.json'); s.releases.clearChannelCache('dev');
  const ctx = await s.releases.getActiveReleaseContext('dev');
  assert.equal(ctx.releaseId, 'release-a');
  assert.equal((await s.baseline.loadBaseline(ctx, async () => [])).status, 'unavailable');
  ctx.pointer.baselineUnavailable = false; ctx.pointer.baseline = { releaseId: 'release-b', reportPeriod: '2026-rp1' };
  assert.equal((await s.baseline.loadBaseline(ctx, async () => { throw Error('failed'); })).status, 'unavailable');
});
test('baseline route validates auth, channel and explicit null; malformed JSON is 400', async () => {
  const calls = [];
  const mocks = { '@/lib/baseline': { setBaseline: async (...args) => { calls.push(args); return {}; } }, '@/app/api/admin/_auth': { requireRole: async () => ({ ok: true, actor: 'admin' }) } };
  const route = loader(mocks)('app/api/admin/releases/baseline/route.ts');
  for (const input of [null, [], { channel: 'invalid', releaseId: null }, { channel: 'dev' }, { channel: 'dev', releaseId: 42 }]) {
    assert.equal((await route.POST({ json: async () => input })).status, 400);
  }
  assert.equal((await route.POST({ json: async () => { throw Error('bad'); } })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await route.POST({ json: async () => ({ channel: 'production', releaseId: null }) })).status, 200);
  assert.equal(calls[0][1], null);
  mocks['@/app/api/admin/_auth'] = { requireRole: async () => ({ ok: false }), authError: () => Response.json({}, { status: 403 }) };
  assert.equal((await loader(mocks)('app/api/admin/releases/baseline/route.ts').POST({})).status, 403);
});
function socialSetup() {
  const mapping = loader()('lib/release-mapping.ts');
  const index = [
    { originalIndex: 0, platform: 'twitter', username: 'one', status: 'active', mentions: [], categories: [{ primaryCategory: 'GLP', secondaryCategory: 'A' }], numComments: 2, numLikes: 3 },
    { originalIndex: 1, platform: 'reddit', username: 'two', status: 'active', mentions: [], categories: [{ primaryCategory: 'Cancer Med', secondaryCategory: 'B' }], numComments: 4, numLikes: 1 },
  ];
  const keyword_stats = Array.from({ length: 30 }, (_, n) => ({ keyword: `kw${n}`, product_category: 'glp', socialmedia_platform: 'twitter', signal_num: 30 - n, raw_num: 100, keyword_type: 'keyword' }));
  const release = { social_media: [{ num_comments: 2, num_likes: 3 }, { num_comments: 4, num_likes: 1 }], keyword_stats };
  const table = mapping.buildSocialAggregateTable(index, keyword_stats);
  const mocks = { '@/lib/releases': { fetchSocialIndex: async () => index, fetchSocialAggregateTable: async () => table, fetchReleaseData: async () => release } };
  return { load: loader(mocks), release, table };
}
test('social unknown category/platform returns empty counts instead of all-category fallback', async () => {
  const s = socialSetup(); const snapshot = s.load('lib/social-snapshot.ts');
  assert.equal((await snapshot.loadSocialSnapshot('x', ['missing'], 'all')).metrics.totalPosts, 0);
  assert.equal((await snapshot.loadSocialSnapshot('x', [], 'unknown')).metrics.totalPosts, 0);
  const union = await snapshot.loadSocialSnapshot('x', ['GLP', 'Cancer Med'], 'all');
  assert.equal(union.metrics.totalPosts, 2); assert.equal(union.metrics.numInteractions, 10);
});
test('baseline keyword lookup includes entries beyond top 25', async () => {
  const s = socialSetup(); const snapshot = s.load('lib/social-snapshot.ts');
  assert.equal((await snapshot.loadSocialSnapshot('x', [], 'all')).keywordRankings.length, 25);
  const full = await snapshot.loadSocialSnapshot('x', [], 'all', true);
  assert.equal(full.keywordRankings.length, 30); assert.equal(full.keywordRankings[29].signalCount, 1);
});
test('missing social metric fields are unavailable, not fake zeros', async () => {
  const s = socialSetup(); s.release.social_media[0].num_likes = null;
  s.release.keyword_stats[0].raw_num = null; s.release.keyword_stats[0].signal_num = null;
  const result = await s.load('lib/social-snapshot.ts').loadSocialSnapshot('x', [], 'all', true);
  assert.ok(result.unavailableMetrics.includes('numInteractions'));
  assert.ok(result.unavailableMetrics.includes('totalRawCount'));
  assert.ok(result.unavailableKeywords.includes('kw0'));
});

test('Copilot comparison metadata excludes dataset rows', () => {
  const meta = pure.comparisonMeta({ status: 'available', releaseId: 'x', label: 'X', data: [{ secretLargeDataset: true }] });
  assert.equal(meta.data, undefined); assert.equal(meta.releaseId, 'x');
});

test('preview baseline is isolated, survives publish, and supports clearing', async () => {
  const s = storageSetup();
  await s.baseline.setBaseline('dev', 'release-a', 'admin');
  await s.baseline.setBaseline('preview', 'release-b', 'admin');
  await s.releases.setChannelRelease('preview', 'release-a', 'admin');
  assert.equal((await s.releases.readChannel('preview')).baseline.releaseId, 'release-b');
  assert.equal((await s.releases.readChannel('dev')).baseline.releaseId, 'release-a');
  assert.equal((await s.releases.readChannel('production')).baseline, null);
  await s.baseline.setBaseline('preview', null, 'admin');
  assert.equal((await s.releases.readChannel('preview')).baseline, null);
  assert.equal((await s.releases.readChannel('preview')).current.releaseId, 'release-a');
});
test('baseline API accepts preview without bypassing admin checks', async () => {
  const calls = [];
  const route = loader({ '@/lib/baseline': { setBaseline: async (...args) => { calls.push(args); return {}; } }, '@/app/api/admin/_auth': { requireRole: async (role) => { assert.equal(role, 'admin'); return { ok: true, actor: 'admin' }; } } })('app/api/admin/releases/baseline/route.ts');
  assert.equal((await route.POST({ json: async () => ({ channel: 'preview', releaseId: 'release-a' }) })).status, 200);
  assert.equal(calls[0][0], 'preview');
});
