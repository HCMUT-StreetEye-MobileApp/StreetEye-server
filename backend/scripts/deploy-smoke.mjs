import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const target = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
assert.ok((target.protocol==='https:' || (target.protocol==='http:' && target.hostname==='127.0.0.1'))
  && target.href===target.origin+'/', 'Supply only the HTTPS service origin or a loopback test server');
const samples=JSON.parse(await readFile(new URL('../data/demo.json',import.meta.url),'utf8'));
async function check(path,body,expected=200){
  const start=performance.now();
  const res=await fetch(target.origin+path,{redirect:'error',signal:AbortSignal.timeout(90000),
    ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  const requestId=res.headers.get('x-request-id');
  const revision=res.headers.get('x-streeteye-revision');
  console.log(JSON.stringify({path,status:res.status,requestId,revision,ms:Math.round(performance.now()-start)}));
  if(process.argv[3]) assert.equal(revision,process.argv[3],'Unexpected deployed revision');
  assert.equal(res.status,expected);
  assert.ok(requestId);
  return res.json();
}
assert.equal((await check('/health')).service,'streeteye-backend');
assert.equal((await check('/health/ready')).checks.database,'up');
await check('/api/v1/config');
await check('/api/v1/me',undefined,401);
for(const region of samples.regions){
  const l=region.landmarks[0];
  const payload={route_revision:region.key,data_mode:'demo',offline:true,geometry:region.route,
    maneuvers:[{maneuver_id:'turn',location:{longitude:l.position[0],latitude:l.position[1]},approach_bearing:l.approach,exit_bearing:l.exit}]};
  const result=await check('/api/v1/route-snapshots',payload);
  assert.equal(result.route_revision,region.key);
  assert.ok(result.hazards.length>0,'No demo points. Check demo seed expiry.');
  assert.ok(result.turn_cues.length>0,'No turn cue');
  console.log(region.key,{hazards:result.hazards.length,cues:result.turn_cues.length});
}
