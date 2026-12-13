import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import collection from '../data/StreetEye.postman_collection.json' with { type: 'json' };
import spec from '../src/docs/openapi.json' with { type: 'json' };
import { createValidator } from '../src/contracts/validation.js';

test('Postman covers every OpenAPI method and validates JSON examples', () => {
  const validate=createValidator();
  const covered=new Set<string>();
  const methods=Object.entries(spec.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([verb,operation]) => ({
      name:verb+' '+path, operation, verb,
      path:path.replace(/\{[^}]+\}/g, ':id'),
    })));
  for(const folder of collection.item) for(const {request} of folder.item){
    const path=request.url.split('?')[0]!.replace('{{baseUrl}}','').replace(/\{\{\w+\}\}/g,':id');
    const method=methods.find(m=>m.verb===request.method.toLowerCase() && m.path===path);
    assert.ok(method,request.url);
    covered.add(method.name);
    const operation=method.operation;
    if('requestBody' in operation && 'application/json' in operation.requestBody.content){
      const schema=operation.requestBody.content['application/json'].schema.$ref.split('/').pop()!;
      assert.ok('body' in request && 'raw' in request.body);
      const body=JSON.parse(request.body.raw.replace('{{eventId}}',randomUUID()).replace('{{observed}}',new Date().toISOString()));
      assert.ok(validate(schema)(body),schema);
    }
  }
  assert.deepEqual(methods.filter(m=>!covered.has(m.name)).map(m=>m.name),[]);
});
