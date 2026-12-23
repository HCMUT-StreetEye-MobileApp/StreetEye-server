import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createValidator } from '../src/contracts/validation.js';
import { policy } from '../src/contracts/schemas.js';
import type { Contributor } from '../src/modules/auth/auth.types.js';

const config = parseEnv({ NODE_ENV: 'test' });
const validate = createValidator();
const rider: Contributor = { contributor_id: randomUUID(), role: 'rider', disabled: false };
const maintainer: Contributor = { contributor_id: randomUUID(), role: 'maintainer', disabled: false };
const auth = { Authorization: 'Bearer a.b.c' };
const report = randomUUID();

type Reply = Record<string, unknown> | undefined | Error;
function harness(who: Contributor, reply: Reply = undefined) {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = { query: async (sql: string, args: unknown[]) => {
    calls.push({ sql, args });
    if (reply instanceof Error) throw reply;
    return { rows: reply ? [reply] : [] };
  } };
  const app = createApp(config, async () => 'up', () => {},
    { verifyToken: async () => ({ authUserId: randomUUID(), sessionId: randomUUID() }), resolveContributor: async () => who },
    undefined, db as never);
  return { api: request(app), calls };
}
const sqlError = (code: string) => Object.assign(new Error('database detail'), { code });
const classification = { report_id: report, hazard_type: 'pothole', original_hazard_type: 'unknown',
  corrected_at: '2026-12-23T03:04:00.000Z', editable_until: null, hazard_id: null, eligibility: 'needs_review' };

test('PATCH report type sends the owner, report, mode and type to the database', async () => {
  const { api, calls } = harness(rider, { result: { replay: false, body: classification } });
  const response = await api.patch(`/api/v1/reports/${report.toUpperCase()}`).set(auth).send({ hazard_type: 'pothole' }).expect(200);
  assert.deepEqual(response.body, classification);
  assert.ok(validate('ReportClassification')(response.body));
  assert.equal(response.headers['idempotency-replayed'], 'false');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(calls[0]!.sql, /reclassify_report/);
  assert.deepEqual(calls[0]!.args, [rider.contributor_id, report, 'demo', 'pothole']);
});

test('PATCH report type replays the same correction', async () => {
  const { api } = harness(rider, { result: { replay: true, body: classification } });
  const response = await api.patch(`/api/v1/reports/${report}`).set(auth).send({ hazard_type: 'pothole' }).expect(200);
  assert.equal(response.headers['idempotency-replayed'], 'true');
});

test('PATCH report type rejects bad input before touching the database', async () => {
  const { api, calls } = harness(rider);
  await api.patch(`/api/v1/reports/${report}`).send({ hazard_type: 'pothole' }).expect(401);
  await api.patch(`/api/v1/reports/${report}`).set(auth).type('text/plain').send('pothole').expect(415);
  await api.patch('/api/v1/reports/not-a-uuid').set(auth).send({ hazard_type: 'pothole' }).expect(422);
  for (const body of [{}, { hazard_type: 'unknown' }, { hazard_type: 'POTHOLE' }, { hazard_type: 'pothole', severity: 'high' }]) {
    const response = await api.patch(`/api/v1/reports/${report}`).set(auth).send(body).expect(422);
    assert.equal(response.body.error.code, 'INVALID_REQUEST');
  }
  assert.equal(calls.length, 0);
});

test('PATCH report type refuses disabled contributors', async () => {
  const { api, calls } = harness({ ...rider, disabled: true });
  await api.patch(`/api/v1/reports/${report}`).set(auth).send({ hazard_type: 'flood' }).expect(403);
  assert.equal(calls.length, 0);
});

for (const [code, status, error] of [['SE410', 409, 'EDIT_WINDOW_CLOSED'], ['SE412', 409, 'REPORT_ALREADY_CLASSIFIED'],
  ['SE404', 404, 'NOT_FOUND'], ['SE403', 403, 'FORBIDDEN'], ['XX000', 503, 'SERVICE_UNAVAILABLE']] as const) {
  test(`PATCH report type maps database ${code} to ${status} ${error}`, async () => {
    const { api } = harness(rider, sqlError(code));
    const response = await api.patch(`/api/v1/reports/${report}`).set(auth).send({ hazard_type: 'roadwork' }).expect(status);
    assert.equal(response.body.error.code, error);
    assert.doesNotMatch(response.text, /database detail/);
  });
}

test('edit window exposed in /config is the 30 minutes enforced by migration 009', async () => {
  assert.equal(policy.experimental.report_type_edit_window_seconds, 1800);
  const { api } = harness(rider);
  const response = await api.get('/api/v1/config').expect(200);
  assert.equal(response.body.experimental.report_type_edit_window_seconds, 1800);
  assert.ok(validate('ClientConfig')(response.body));
});

test('moderation routes require an active maintainer', async () => {
  for (const who of [rider, { ...maintainer, disabled: true }]) {
    const { api, calls } = harness(who);
    await api.get('/api/v1/moderation/photos').set(auth).expect(403);
    await api.get(`/api/v1/moderation/photos/${report}/1`).set(auth).expect(403);
    await api.post(`/api/v1/moderation/photos/${report}/1/decision`).set(auth).send({ decision: 'approved' }).expect(403);
    assert.equal(calls.length, 0);
  }
  await harness(maintainer).api.get('/api/v1/moderation/photos').expect(401);
});

test('moderation queue defaults to pending, coerces limit and validates its query', async () => {
  const item = { report_id: report, photo_no: 1, mime_type: 'image/webp', uploaded_at: '2026-12-23T03:00:00.000Z', captured_at: null,
    caption: null, moderation_status: 'pending', moderated_at: null, hazard_type: 'unknown', hazard_id: null, hazard_status: null,
    url: `/api/v1/moderation/photos/${report}/1` };
  const { api, calls } = harness(maintainer, { result: [item] });
  const response = await api.get('/api/v1/moderation/photos').set(auth).expect(200);
  assert.deepEqual(response.body, { data_mode: 'demo', status: 'pending', items: [item] });
  assert.ok(validate('ModerationQueue')(response.body));
  assert.deepEqual(calls[0]!.args, [maintainer.contributor_id, 'demo', 'pending', 50]);
  await api.get('/api/v1/moderation/photos?status=approved&limit=5').set(auth).expect(200);
  assert.deepEqual(calls[1]!.args, [maintainer.contributor_id, 'demo', 'approved', 5]);
  for (const query of ['status=deleted', 'limit=0', 'limit=101', 'data_mode=pilot']) {
    await api.get(`/api/v1/moderation/photos?${query}`).set(auth).expect(422);
  }
  assert.equal(calls.length, 2);
});

test('moderation image streams private bytes and hides missing photos', async () => {
  const bytes = Buffer.from('RIFF0000WEBP');
  const { api, calls } = harness(maintainer, { mime: 'image/webp', content: bytes });
  const response = await api.get(`/api/v1/moderation/photos/${report}/2`).set(auth).expect(200).expect('Content-Type', /image\/webp/);
  assert.deepEqual(response.body, bytes);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(calls[0]!.args, [maintainer.contributor_id, report, 'demo', 2]);
  await harness(maintainer).api.get(`/api/v1/moderation/photos/${report}/1`).set(auth).expect(404);
  await api.get(`/api/v1/moderation/photos/${report}/21`).set(auth).expect(404);
});

test('moderation decision validates input and passes the reason through', async () => {
  const decision = { report_id: report, photo_no: 1, moderation_status: 'rejected', moderated_at: '2026-12-23T03:10:00.000Z' };
  const { api, calls } = harness(maintainer, { result: { replay: false, body: decision } });
  const response = await api.post(`/api/v1/moderation/photos/${report}/1/decision`).set(auth)
    .send({ decision: 'rejected', reason: 'Lộ biển số xe' }).expect(200);
  assert.deepEqual(response.body, decision);
  assert.ok(validate('ModerationDecision')(response.body));
  assert.equal(response.headers['idempotency-replayed'], 'false');
  assert.deepEqual(calls[0]!.args, [maintainer.contributor_id, report, 'demo', 1, 'rejected', 'Lộ biển số xe']);
  for (const body of [{}, { decision: 'pending' }, { decision: 'approved', reason: '' }, { decision: 'approved', note: 'x' }]) {
    await api.post(`/api/v1/moderation/photos/${report}/1/decision`).set(auth).send(body).expect(422);
  }
  await api.post(`/api/v1/moderation/photos/${report}/1/decision`).set(auth).type('text/plain').send('approved').expect(415);
  assert.equal(calls.length, 1);
});

test('moderation decision maps a missing photo to 404', async () => {
  const { api } = harness(maintainer, sqlError('SE404'));
  await api.post(`/api/v1/moderation/photos/${report}/1/decision`).set(auth).send({ decision: 'approved' }).expect(404);
});
