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
  if(region.key==='bk'){
    // Mirror Mobile DemoTrip.q10. The destination must not pick up the earlier turn.
    payload.route_revision='demo-trip-q10-1';
    payload.maneuvers[0].maneuver_id='demo-trip-q10-turn';
    payload.maneuvers.push({maneuver_id:'demo-trip-q10-arrive',location:{longitude:106.664659,latitude:10.777263},
      approach_bearing:52,exit_bearing:52});
  }
  const result=await check('/api/v1/route-snapshots',payload);
  assert.equal(result.route_revision,payload.route_revision);
  // Nearby routes can share hazards. Extra points must not mask an expired seed.
  for(const h of region.hazards){
    assert.ok(result.hazards.some(point=>point.hazard_type===h.type &&
      Math.abs(point.location.longitude-h.position[0])<0.00001 &&
      Math.abs(point.location.latitude-h.position[1])<0.00001),region.key+' missing '+h.key+'. Check demo seed expiry.');
  }
  assert.equal(result.turn_cues.length,1);
  const {maneuver_id,cue}=result.turn_cues[0];
  assert.equal(maneuver_id,payload.maneuvers[0].maneuver_id);
  assert.equal(cue.instruction_vi,l.instruction);
  assert.ok(cue.images.every(image=>image.offline_allowed===true));
  if(region.key==='bk'){
    assert.deepEqual(result.cue_fallbacks,[{maneuver_id:'demo-trip-q10-arrive',reason:'NO_ELIGIBLE_CUE'}]);
  }
  console.log(region.key,{hazards:result.hazards.length,cues:result.turn_cues.length});
}
