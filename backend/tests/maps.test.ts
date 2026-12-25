import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createValidator } from '../src/contracts/validation.js';
import { mapExamples } from '../src/contracts/maps.js';
import { Quota, TtlCache } from '../src/modules/maps/guard.js';
import { mapsFromConfig, type MapsDependencies } from '../src/modules/maps/maps.routes.js';
import { MapProviderError, VietMap, alignIntervals, type MapProvider, type RoutePath } from '../src/modules/maps/vietmap.js';

const config = parseEnv({ NODE_ENV: 'test' });
const quiet = () => {};
const validate = createValidator();
// Plain boolean: the ajv type guard would narrow response bodies to unknown.
const valid = (schema: string, value: unknown): boolean => validate(schema)(value);
const appWith = (maps: MapsDependencies) => createApp(config, async () => 'not_configured', quiet, undefined, undefined, undefined, maps);

const bk = { latitude: 10.7725, longitude: 106.658 };
const home = { latitude: 10.768, longitude: 106.6668 };
const path = (points = 3, distance = 1180): RoutePath => ({
  distance, time: 212000, bbox: [106.658, 10.768, 106.6668, 10.7725],
  coordinates: Array.from({ length: points }, (_, i) => [106.6668 - i * 0.0001, 10.768 + i * 0.0001] as [number, number]),
  instructions: [{ distance, time: 212000, sign: 0, interval: [0, points - 1], text: 'Đi thẳng', street_name: '', heading: 10 }],
});

/** Counts calls so tests can tell a cache hit from a provider call. */
function fakeProvider(overrides: Partial<MapProvider> = {}) {
  const calls: string[] = [];
  const provider: MapProvider = {
    async autocomplete(text, focus) { calls.push(`autocomplete:${text}:${focus.latitude},${focus.longitude}`); return mapExamples.suggestions.items; },
    async place(refId) { calls.push('place:' + refId); return { ...mapExamples.place }; },
    async route() { calls.push('route'); return path(); },
    ...overrides,
  };
  return { provider, calls };
}
const deps = (provider?: MapProvider, extra: Partial<MapsDependencies> = {}): MapsDependencies =>
  ({ provider, dailyLimit: 100, perMinuteLimit: 100, ...extra });

// ---- VietMap client: the exact requests it sends and how it reads replies ----

function fakeFetch(...replies: (Response | Error)[]) {
  const urls: URL[] = [];
  const request = (async (input: string | URL | Request) => {
    urls.push(new URL(String(input)));
    const reply = replies.shift();
    if (!reply) throw new Error('no reply queued');
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch;
  return { request, urls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('autocomplete sends text, lat,lng focus and the key, and fills missing names', async () => {
  const { request, urls } = fakeFetch(json([
    { ref_id: 'auto:1', name: 'Bách khoa', address: 'Q.10', display: 'Bách khoa, Q.10', lat: 1 },
    { ref_id: 'auto:2', name: null, address: '', display: '268 Lý Thường Kiệt' },
    { name: 'no ref id' },
  ]));
  const items = await new VietMap('secret-key', 1000, request).autocomplete('bách khoa', { latitude: 10.77, longitude: 106.66 });
  const url = urls[0]!;
  assert.equal(url.origin + url.pathname, 'https://maps.vietmap.vn/api/autocomplete/v4');
  assert.equal(url.searchParams.get('apikey'), 'secret-key');
  assert.equal(url.searchParams.get('text'), 'bách khoa');
  assert.equal(url.searchParams.get('focus'), '10.77,106.66');
  assert.deepEqual(items, [
    { ref_id: 'auto:1', name: 'Bách khoa', address: 'Q.10', display: 'Bách khoa, Q.10' },
    { ref_id: 'auto:2', name: '268 Lý Thường Kiệt', address: '268 Lý Thường Kiệt', display: '268 Lý Thường Kiệt' },
  ]);
});

test('place uses refid and maps lat/lng; a reply without coordinates is not found', async () => {
  const { request, urls } = fakeFetch(json({ display: 'BK', name: 'BK', address: '268 LTK', lat: 10.7725, lng: 106.658 }), json({ name: 'x' }));
  const client = new VietMap('k', 1000, request);
  assert.deepEqual(await client.place('auto:1'), { name: 'BK', address: '268 LTK', display: 'BK', latitude: 10.7725, longitude: 106.658 });
  assert.equal(urls[0]!.pathname, '/api/place/v4');
  assert.equal(urls[0]!.searchParams.get('refid'), 'auto:1');
  assert.equal(urls[0]!.searchParams.has('ref_id'), false);
  assert.equal(await client.place('auto:2'), null);
});

test('route sends two lat,lng points for a motorcycle and returns GeoJSON order', async () => {
  const { request, urls } = fakeFetch(json({ code: 'OK', paths: [{
    distance: 900.5, time: 120000, bbox: [106.65, 10.76, 106.67, 10.78],
    points: { type: 'LineString', coordinates: [[106.6668, 10.768], [106.6631, 10.7702], [106.658, 10.7725]] },
    instructions: [{ distance: 900.5, heading: -30, sign: 0, interval: [0, 9], text: 'Đi thẳng', time: 120000, street_name: 'LTK' }],
  }] }));
  const route = await new VietMap('k', 1000, request).route(home, bk, 'motorcycle');
  const url = urls[0]!;
  assert.equal(url.pathname, '/api/route/v4');
  assert.deepEqual(url.searchParams.getAll('point'), ['10.768,106.6668', '10.7725,106.658']);
  assert.equal(url.searchParams.get('vehicle'), 'motorcycle');
  assert.equal(url.searchParams.get('points_encoded'), 'false');
  assert.deepEqual(route?.coordinates[0], [106.6668, 10.768]);
  assert.deepEqual(route?.instructions[0]?.interval, [0, 2], 'an interval past the geometry is realigned to it');
  assert.equal(route?.instructions[0]?.heading, 330, 'heading is normalised to 0..360');
});

test('maneuvers move to their distance along the geometry when VietMap intervals do not cover it', () => {
  // An L: five ~109 m steps east, then five ~111 m steps north. The turn is point 5.
  const coordinates = [
    ...Array.from({ length: 6 }, (_, i) => [106.66 + i * 0.001, 10.77] as [number, number]),
    ...Array.from({ length: 5 }, (_, i) => [106.665, 10.77 + (i + 1) * 0.001] as [number, number]),
  ];
  const steps = [
    { distance: 546, interval: [0, 1] as [number, number] },
    { distance: 553, interval: [1, 2] as [number, number] },
    { distance: 0, interval: [2, 2] as [number, number] },
  ];
  assert.deepEqual(alignIntervals(coordinates, steps), [[0, 5], [5, 10], [10, 10]]);
  const covering = steps.map((step, k) => ({ ...step, interval: ([[0, 5], [5, 10], [10, 10]] as [number, number][])[k]! }));
  assert.deepEqual(alignIntervals(coordinates, covering), [[0, 5], [5, 10], [10, 10]], 'intervals that end on the last point are kept');
});

test('route result codes map to null or provider errors', async () => {
  const run = (code: string) => new VietMap('k', 1000, fakeFetch(json({ code, messages: null, paths: [] })).request).route(home, bk, 'motorcycle');
  assert.equal(await run('ZERO_RESULTS'), null);
  await assert.rejects(run('OVER_DAILY_LIMIT'), (e) => e instanceof MapProviderError && e.kind === 'quota');
  await assert.rejects(run('INVALID_REQUEST'), (e) => e instanceof MapProviderError && e.kind === 'invalid');
  await assert.rejects(run('ERROR_UNKNOWN'), (e) => e instanceof MapProviderError && e.kind === 'unavailable');
});

test('HTTP 401 is auth and 423 is quota, without retrying', async () => {
  for (const [status, kind] of [[401, 'auth'], [423, 'quota'], [429, 'quota']] as const) {
    const { request, urls } = fakeFetch(json({ message: 'no' }, status), json([]));
    await assert.rejects(new VietMap('k', 1000, request).autocomplete('ab', home), (e) => e instanceof MapProviderError && e.kind === kind);
    assert.equal(urls.length, 1);
  }
});

test('a network error or 5xx is retried once, then reported unavailable', async () => {
  const recovered = fakeFetch(new TypeError('fetch failed'), json([]));
  assert.deepEqual(await new VietMap('k', 1000, recovered.request).autocomplete('ab', home), []);
  assert.equal(recovered.urls.length, 2);
  const down = fakeFetch(json({}, 502), json({}, 503));
  await assert.rejects(new VietMap('k', 1000, down.request).autocomplete('ab', home), (e) => e instanceof MapProviderError && e.kind === 'unavailable');
});

test('a slow provider times out instead of holding the request', async () => {
  const hang = (async (_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  })) as typeof fetch;
  const started = Date.now();
  await assert.rejects(new VietMap('k', 500, hang).place('x'), (e) => e instanceof MapProviderError && e.kind === 'unavailable');
  assert.ok(Date.now() - started < 2500);
});

// ---- Guards ----

test('cache entries expire and the oldest goes first when full', () => {
  let now = 0;
  const cache = new TtlCache<number>(1000, 2, () => now);
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c'), 3);
  now = 1000;
  assert.equal(cache.get('c'), undefined);
});

test('quota limits each operation per minute and per Vietnam day', () => {
  let now = Date.UTC(2026, 11, 22, 16, 59, 0); // 23:59 in Vietnam
  const quota = new Quota(3, 2, () => now);
  assert.equal(quota.take('route'), true);
  assert.equal(quota.take('route'), true);
  assert.equal(quota.take('route'), false, 'minute limit');
  assert.equal(quota.take('place'), true, 'separate operation');
  now += 60_000; // 00:00 next day in Vietnam: both windows reset
  assert.equal(quota.take('route'), true);
  assert.equal(quota.take('route'), true);
  now += 60_000;
  assert.equal(quota.take('route'), true);
  assert.equal(quota.take('route'), false, 'daily limit');
});

// ---- HTTP endpoints ----

test('without VIETMAP_API_KEY every map endpoint answers 503 and the default config has no provider', async () => {
  assert.equal(mapsFromConfig(config).provider, undefined);
  const app = appWith(mapsFromConfig(config));
  for (const response of [
    await request(app).get('/api/v1/maps/autocomplete?q=bach khoa'),
    await request(app).get('/api/v1/maps/place?ref_id=auto:1'),
    await request(app).post('/api/v1/maps/route').send(mapExamples.routeRequest),
  ]) {
    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'MAPS_UNAVAILABLE');
  }
});

test('autocomplete validates, rounds the focus and serves repeats from cache', async () => {
  const { provider, calls } = fakeProvider();
  const app = appWith(deps(provider));
  const first = await request(app).get('/api/v1/maps/autocomplete').query({ q: '  Bách   khoa ', focus_latitude: 10.77251, focus_longitude: 106.65849 }).expect(200);
  assert.ok(valid('MapSuggestionList', first.body));
  await request(app).get('/api/v1/maps/autocomplete').query({ q: 'bách khoa', focus_latitude: '10.7731', focus_longitude: '106.6612' }).expect(200);
  assert.deepEqual(calls, ['autocomplete:Bách khoa:10.77,106.66']);
  await request(app).get('/api/v1/maps/autocomplete').query({ q: 'bk' }).expect(200);
  assert.equal(calls[1], 'autocomplete:bk:10.78,106.7', 'defaults to Ho Chi Minh City');
  for (const query of [{}, { q: 'a' }, { q: '   ' }, { q: 'bk', focus_latitude: 10 }, { q: 'bk', focus_latitude: 'x', focus_longitude: 1 }]) {
    const response = await request(app).get('/api/v1/maps/autocomplete').query(query).expect(422);
    assert.equal(response.body.error.code, 'INVALID_REQUEST', JSON.stringify(query));
  }
  assert.equal(calls.length, 2, 'invalid input never reaches the provider');
});

test('place returns coordinates, caches them, and 404s an unknown ref_id', async () => {
  const { provider, calls } = fakeProvider({ async place(refId) { calls.push(refId); return refId === 'gone' ? null : { ...mapExamples.place }; } });
  const app = appWith(deps(provider));
  const response = await request(app).get('/api/v1/maps/place').query({ ref_id: 'auto:1' }).expect(200);
  assert.ok(valid('MapPlace', response.body));
  assert.equal(response.body.ref_id, 'auto:1');
  await request(app).get('/api/v1/maps/place').query({ ref_id: 'auto:1' }).expect(200);
  assert.equal((await request(app).get('/api/v1/maps/place').query({ ref_id: 'gone' }).expect(404)).body.error.code, 'NOT_FOUND');
  await request(app).get('/api/v1/maps/place').expect(422);
  assert.deepEqual(calls, ['auto:1', 'gone']);
});

test('route returns a contract-valid motorcycle route with a stable revision', async () => {
  const { provider } = fakeProvider();
  const app = appWith(deps(provider));
  const first = await request(app).post('/api/v1/maps/route').send({ origin: home, destination: bk }).expect(200);
  assert.ok(valid('MapRoute', first.body), JSON.stringify(validate('MapRoute').errors));
  assert.equal(first.body.vehicle, 'motorcycle');
  assert.deepEqual(first.body.paths[0].points.coordinates[0], [106.6668, 10.768]);
  assert.match(first.body.route_revision, /^vm-/);
  const again = await request(app).post('/api/v1/maps/route').send({ origin: home, destination: bk }).expect(200);
  assert.equal(again.body.route_revision, first.body.route_revision);
});

test('route refuses bad input before spending quota', async () => {
  const { provider, calls } = fakeProvider();
  const app = appWith(deps(provider));
  const cases: [unknown, number, string][] = [
    [{ origin: home }, 422, 'INVALID_REQUEST'],
    [{ origin: { latitude: 91, longitude: 0 }, destination: bk }, 422, 'INVALID_COORDINATES'],
    [{ origin: { latitude: 48.85, longitude: 2.35 }, destination: bk }, 422, 'INVALID_COORDINATES'],
    [{ origin: home, destination: home }, 422, 'INVALID_COORDINATES'],
    [{ origin: home, destination: bk, vehicle: 'truck' }, 422, 'INVALID_REQUEST'],
    [{ origin: home, destination: bk, points_encoded: true }, 422, 'INVALID_REQUEST'],
    [{ origin: home, destination: { latitude: 10.9, longitude: 107.2 } }, 413, 'ROUTE_TOO_LARGE'],
  ];
  for (const [body, status, code] of cases) {
    const response = await request(app).post('/api/v1/maps/route').send(body as object);
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.body.error.code, code, JSON.stringify(body));
  }
  assert.equal(calls.length, 0);
});

test('a route too long or too detailed for route-snapshots is 413, no route is 422', async () => {
  for (const [result, status, code] of [
    [path(2001), 413, 'ROUTE_TOO_LARGE'], [path(3, 50001), 413, 'ROUTE_TOO_LARGE'], [null, 422, 'NO_ROUTE'],
  ] as const) {
    const app = appWith(deps(fakeProvider({ async route() { return result; } }).provider));
    const response = await request(app).post('/api/v1/maps/route').send({ origin: home, destination: bk });
    assert.equal(response.status, status);
    assert.equal(response.body.error.code, code);
  }
});

test('provider failures become 503, 429 or 422 without leaking details', async () => {
  for (const [error, status, code] of [
    [new MapProviderError('auth', 401), 503, 'MAPS_UNAVAILABLE'],
    [new MapProviderError('unavailable'), 503, 'MAPS_UNAVAILABLE'],
    [new MapProviderError('quota', 423), 429, 'RATE_LIMITED'],
    [new MapProviderError('invalid'), 422, 'INVALID_COORDINATES'],
  ] as const) {
    const logged: unknown[] = [];
    const app = createApp(config, async () => 'not_configured', (event, fields) => logged.push([event, fields]), undefined, undefined, undefined,
      deps(fakeProvider({ async route() { throw error; } }).provider));
    const response = await request(app).post('/api/v1/maps/route').send({ origin: home, destination: bk });
    assert.equal(response.status, status);
    assert.equal(response.body.error.code, code);
    assert.doesNotMatch(response.text, /VietMap|HTTP 4/);
    assert.doesNotMatch(JSON.stringify(logged), /10\.768|106\.6668/, 'positions are never logged');
    if (status === 429) assert.equal(response.headers['retry-after'], '60');
  }
});

test('the server-side quota answers 429 once a limit is reached', async () => {
  const { provider, calls } = fakeProvider();
  const app = appWith(deps(provider, { perMinuteLimit: 1 }));
  await request(app).get('/api/v1/maps/autocomplete?q=one').expect(200);
  const response = await request(app).get('/api/v1/maps/autocomplete?q=two').expect(429);
  assert.equal(response.body.error.code, 'RATE_LIMITED');
  await request(app).get('/api/v1/maps/autocomplete?q=one').expect(200);
  assert.equal(calls.length, 1, 'cached results are still served');
});

test('client throttle leaves capacity for another caller and does not charge cached results', async () => {
  const {provider,calls}=fakeProvider();
  const render=parseEnv({NODE_ENV:'test',RENDER_GIT_COMMIT:'a'.repeat(40)});
  const app=createApp(render,async ()=>'up',quiet,undefined,undefined,undefined,
    deps(provider,{clientLimit:1,perMinuteLimit:2,now:()=>0}));
  const ask=(q:string,ip:string)=>request(app).get('/api/v1/maps/autocomplete?q='+q).set('X-Forwarded-For',ip);
  await ask('one','192.0.2.1').expect(200);
  await ask('two','192.0.2.8, 192.0.2.1').expect(429).expect('Retry-After','60');
  await ask('one','192.0.2.1').expect(200);
  await ask('two','192.0.2.2').expect(200);
  assert.equal(calls.length,2);
});

test('a local request cannot elect a new budget with forwarded headers', async () => {
  const app=appWith(deps(fakeProvider().provider,{clientLimit:1,now:()=>0}));
  await request(app).get('/api/v1/maps/place?ref_id=one').set('X-Forwarded-For','192.0.2.1').expect(200);
  await request(app).get('/api/v1/maps/place?ref_id=two').set('X-Forwarded-For','192.0.2.2').expect(429);
});

test('every provider attempt reserves budget, even after retry and client recreation', async () => {
  const fake=fakeFetch(json({},503),json([]));
  const operations:string[]=[];
  const make=()=>new VietMap('test',5000,fake.request,undefined,async operation=>operations.push(operation)<=2);
  assert.deepEqual(await make().autocomplete('BK',bk),[]);
  await assert.rejects(make().autocomplete('BK',bk),{kind:'quota'});
  assert.deepEqual(operations,['autocomplete','autocomplete','autocomplete']);
  assert.equal(fake.urls.length,2);
});

test('a missing quota database never falls through to the provider',async()=>{
  const mock=fakeFetch(json([]));
  const api=new VietMap('test',5000,mock.request,undefined,async()=>{throw Error('private failure');});
  await request(appWith(deps(api))).get('/api/v1/maps/autocomplete?q=BK').expect(503);
  assert.equal(mock.urls.length,0);
});

test('map examples match their schemas', () => {
  for (const [schema, value] of [
    ['MapSuggestionList', mapExamples.suggestions], ['MapPlace', mapExamples.place],
    ['MapRouteRequest', mapExamples.routeRequest], ['MapRoute', mapExamples.route],
  ] as const) assert.ok(valid(schema, value), schema + ' ' + JSON.stringify(validate(schema).errors));
});
