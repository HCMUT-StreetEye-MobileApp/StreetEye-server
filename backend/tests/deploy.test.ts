import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rootCertificates } from 'node:tls';
import { parseEnv } from '../src/config/env.js';
import { connectionSettings } from '../src/db/database.js';
import request from 'supertest';
import { createApp } from '../src/app.js';

test('the deployment header only exposes a full commit hash',async()=>{
  const probe=(value:string)=>request(createApp(parseEnv({RENDER_GIT_COMMIT:value}),async()=>'up',()=>{})).get('/health');
  await probe('f'.repeat(40)).expect(200).expect('X-StreetEye-Revision','f'.repeat(40));
  assert.equal((await probe('invalid-value')).headers['x-streeteye-revision'],undefined);
});

test('a hosted CA works with verified TLS, escaped newlines and no file',()=>{
  const ca=rootCertificates[0]!.trim();
  const config=parseEnv({DB_SSL_CA_PEM:ca.replaceAll('\n','\\n')});
  assert.deepEqual(connectionSettings(config,'postgres://localhost/db').ssl,{rejectUnauthorized:true,ca});
  assert.throws(()=>parseEnv({DB_SSL_CA_PATH:'file', DB_SSL_CA_PEM:ca}),/DB_SSL_CA_PEM/);
  assert.throws(()=>parseEnv({DB_SSL:'disable', DB_SSL_CA_PEM:ca}),/DB_SSL_CA_PEM/);
  assert.throws(()=>parseEnv({DB_SSL_CA_PEM:'wrong-secret'}),e=>e instanceof Error && !e.message.includes('wrong-secret'));
});
