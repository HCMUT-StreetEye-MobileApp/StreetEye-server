import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rootCertificates } from 'node:tls';
import { parseEnv } from '../src/config/env.js';
import { connectionSettings } from '../src/db/database.js';

test('a hosted CA works with verified TLS, escaped newlines and no file',()=>{
  const ca=rootCertificates[0]!.trim();
  const config=parseEnv({DB_SSL_CA_PEM:ca.replaceAll('\n','\\n')});
  assert.deepEqual(connectionSettings(config,'postgres://localhost/db').ssl,{rejectUnauthorized:true,ca});
  assert.throws(()=>parseEnv({DB_SSL_CA_PATH:'file', DB_SSL_CA_PEM:ca}),/DB_SSL_CA_PEM/);
  assert.throws(()=>parseEnv({DB_SSL:'disable', DB_SSL_CA_PEM:ca}),/DB_SSL_CA_PEM/);
  assert.throws(()=>parseEnv({DB_SSL_CA_PEM:'wrong-secret'}),e=>e instanceof Error && !e.message.includes('wrong-secret'));
});
