import {test} from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';

test('request logs use operation IDs, omit client values and correlate one outcome per request',async()=>{
  const rows:Record<string,unknown>[]=[];
  const app=createApp(parseEnv({NODE_ENV:'test'}),async()=>'down',(event,fields)=>rows.push({event,...fields}));
  const res=await request(app).get('/api/v1/reports/private-marker?key=secret-query')
    .set('Authorization','Bearer private-token').set('X-Request-Id','user-id').expect(401);
  await request(app).post('/api/v1/route-snapshots').type('json').send('{"gps":"private-point",').expect(400);
  await request(app).get('/private-path').expect(404);
  await request(app).get('/health/ready').expect(503);
  const http=rows.filter(r=>r.event==='http.request');
  assert.equal(http.length,4);
  assert.deepEqual(http.map(r=>r.operation),['getOwnReport','createRouteSnapshot','other','getReadiness']);
  assert.equal(http[0]!.requestId,res.headers['x-request-id']);
  assert.equal(http[0]!.errorCode,res.body.error.code);
  assert.equal(http[3]!.status,503);
  assert.doesNotMatch(JSON.stringify(rows),/private-|secret-query|user-id/);
});

test('monitoring summary separates replay, aborted requests, client and server errors',()=>{
  const events=[201,200,409,503,null].map((status,i)=>JSON.stringify({event:'http.request',operation:'createReport',
    status,aborted:status===null,replay:status===200,durationMs:i+1}));
  const result=spawnSync(process.execPath,['scripts/metrics.mjs'],{encoding:'utf8',input:['http.request invalid',...events].join('\n')});
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),{ignored:1,operations:[{operation:'createReport',total:5,completed:4,
    replayed:1,aborted:1,http4xx:1,http5xx:1,p95Ms:4,statuses:{201:1,200:1,409:1,503:1}}]});
});
