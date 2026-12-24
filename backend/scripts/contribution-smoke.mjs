import 'dotenv/config';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import sharp from 'sharp';
import {Client} from 'pg';
import {parseEnv} from '../dist/config/env.js';
import {connectionSettings} from '../dist/db/database.js';
import {createApp} from '../dist/app.js';
import {createValidator} from '../dist/contracts/validation.js';
import {policy} from '../dist/contracts/schemas.js';
import {applyMigrations,loadMigrations} from '../dist/db/migrations.js';
import {exerciseOfflineReview} from './offline-review-fixture.mjs';
const cfg=parseEnv(process.env),db=new Client(connectionSettings(cfg,cfg.DIRECT_URL));
const validate=createValidator();
const ids=[randomUUID(),randomUUID(),randomUUID()];
let actor=ids[0];
const roles={};
// COMMIT runs the deferred constraint triggers as the role of that transaction;
// RELEASE SAVEPOINT and the final ROLLBACK never do. Run them now, then defer
// again for the next statement (every deferrable constraint is INITIALLY DEFERRED).
const commitChecks=()=>db.query('SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED');
// Emulate separate HTTP transactions inside a rollback-only fixture.
const adapter={async query(sql,args){
 await db.query('SAVEPOINT http_request');
 try {const rows=await db.query(sql,args);await commitChecks();await db.query('RELEASE SAVEPOINT http_request');return rows;}
 catch(e){await db.query('ROLLBACK TO SAVEPOINT http_request');await db.query('RELEASE SAVEPOINT http_request');console.error('SQLSTATE',e.code);throw e;}
},async connect(){
 // The API opens a read transaction for a complete snapshot. Keep its reads
 // inside the outer rollback-only test transaction so it sees the test writes.
 return {release(){},query:(sql,args)=>{
   if(sql.startsWith('BEGIN ISOLATION LEVEL')) return db.query('SAVEPOINT route_snapshot');
   if(sql==='COMMIT') return db.query('RELEASE SAVEPOINT route_snapshot');
   if(sql==='ROLLBACK') return db.query('ROLLBACK TO SAVEPOINT route_snapshot');
   return db.query(sql,args);
 }};
}};
const app=createApp(cfg,async()=>'up',()=>{},{
 verifyToken:async()=>({authUserId:actor,sessionId:actor}),
 resolveContributor:async()=>({contributor_id:actor,role:roles[actor]??'rider',disabled:false})
},adapter);
const api=request(app), auth={Authorization:'Bearer a.b.c'};
let stage='setup';
try{
 await db.connect();await db.query('BEGIN');
 if(process.argv.includes('--preview-matching')){
   await db.query(await readFile(new URL('../migrations/008_parallel_road_matching.sql',import.meta.url),'utf8'));
 }
 // Apply migrations that are not yet committed, then roll them back with the fixtures.
 if(process.argv.includes('--preview-pending')) console.log('Previewing',await applyMigrations(db,await loadMigrations()));
 for(const id of ids){
   await db.query('INSERT INTO auth.users(id) VALUES($1)',[id]);
   await db.query('INSERT INTO public.contributors(contributor_id,auth_user_id) VALUES($1,$1)',[id]);
 }
 await db.query('SET LOCAL ROLE streeteye_backend');
 const report={source:'manual',classification_method:'chosen',hazard_type:'flood',data_mode:'demo',client_event_id:randomUUID(),observed_at:new Date().toISOString(),position:{longitude:106.8015,latitude:10.8815},accuracy_m:3,heading_deg:45};
 const post=(path,body)=>api.post('/api/v1/'+path).set(auth).send(body);
 stage='report';
 const created=(await post('reports',report).expect(201)).body;
 assert.ok(validate('ReportReceipt')(created)); assert.ok(created.hazard_id);
 const hid=created.hazard_id,rid=created.report_id;
 const route={data_mode:'demo',route_revision:'ride-11',offline:true,maneuvers:[],
   geometry:{type:'LineString',coordinates:[[106.8014,10.8814],[106.8016,10.8816]]}};
 const snapshot=async()=>{
   const response=await post('route-snapshots',route).expect(200);
   assert.ok(validate('RouteSnapshot')(response.body));
   return response.body;
 };
 const before=await snapshot();
 assert.ok(before.hazards.some(h=>h.hazard_id===hid));
 assert.deepEqual((await post('reports',report).expect(200)).body,created);
 await post('reports',{...report,severity:'high'}).expect(409);
 const detail=()=>api.get('/api/v1/hazards/'+hid+'?data_mode=demo');
 const status=async(expected)=>assert.equal((await detail().expect(200)).body.status,expected);
 await status('pending');
 stage='photos';
 const photo=await sharp({create:{width:4,height:4,channels:3,background:'red'}}).png().toBuffer();
 const uploadId=randomUUID();
 const upload=()=>api.post('/api/v1/reports/'+rid+'/photos').set(auth).set('Idempotency-Key',uploadId).type('image/png').send(photo);
 await upload().expect(201);await upload().expect(200);
 const own=()=>api.get('/api/v1/reports/'+rid).set(auth);
 const stored=(await own().expect(200)).body;
 assert.ok(validate('Report')(stored));assert.equal(stored.photos.length,1);
 await api.get(stored.photos[0].url).set(auth).expect(200).expect('Content-Type',/webp/);
 assert.equal((await detail()).body.photos.length,0);
 await db.query('RESET ROLE');await db.query("UPDATE public.report_photos SET moderation_status='approved' WHERE report_id=$1",[rid]);await db.query('SET LOCAL ROLE streeteye_backend');
 const publicHazard=(await detail().expect(200)).body;
 assert.ok(validate('Hazard')(publicHazard));
 const link=publicHazard.photos[0].url;
 await api.get(link).expect(200);await api.get(link.replace(/key=./,'key=x')).expect(404);
 await db.query('RESET ROLE');await db.query("UPDATE public.report_photos SET moderation_status='rejected' WHERE report_id=$1",[rid]);await db.query('SET LOCAL ROLE streeteye_backend');
 await api.get(link).expect(404);
 stage='verification';
 const vote=async(result,extra={})=>{
 const body={client_event_id:randomUUID(),data_mode:'demo',result,observed_at:new Date().toISOString(),position:report.position,accuracy_m:4,...extra};
 const path='hazards/'+hid+'/verifications';
 const ack=(await post(path,body).expect(201)).body;assert.ok(validate('VerificationReceipt')(ack));
 assert.deepEqual((await post(path,body).expect(200)).body,ack);return ack;};
 await vote('still_present');await status('pending');
 actor=ids[1];await own().expect(404);await upload().expect(404);
 await vote('still_present');await status('active');
 const late=await vote('cleared',{observed_at:new Date(Date.now()-60000).toISOString()});assert.equal(late.effective_at_receipt,false);
 await vote('cleared');const once=(await detail().expect(200)).body;assert.ok(once.alert_eligible && once.is_disputed);
 actor=ids[2];await vote('cleared');await status('resolved');
 stage='offline review and route refresh';
 const readReport=id=>api.get('/api/v1/reports/'+id).set(auth).expect(200);
 await exerciseOfflineReview({owner:actor,otherOwner:ids[0],post,readReport,report,oldHazard:hid,before,after:await snapshot()});
 assert.equal((await vote('still_present')).eligible_for_score,false);
 stage='sensor';
 const sensor={...report,client_event_id:randomUUID(),source:'sensor_confirmed',accuracy_m:null,confirmed_at:new Date().toISOString()};
 delete sensor.classification_method;
 const sensorAck=(await post('reports',sensor).expect(201)).body;
 assert.equal(sensorAck.eligibility,'needs_review');
 assert.equal(sensorAck.hazard_id,null);
 await post('reports',{...sensor,confirmed_at:'2000-01-01T00:00:00Z'}).expect(422);
 stage='matching';
 // Use DB time to guarantee an observation later than the resolved episode.
 const fresh={...report,client_event_id:randomUUID(),observed_at:(await db.query('SELECT clock_timestamp() AS t')).rows[0].t.toISOString()};
 const second=(await post('reports',fresh).expect(201)).body;assert.notEqual(second.hazard_id,hid);
 assert.ok(second.hazard_id);
 const delayed={...fresh,client_event_id:randomUUID(),observed_at:report.observed_at};
 const delayedReceipt=(await post('reports',delayed).expect(201)).body;
 assert.equal(delayedReceipt.hazard_id,null);
 assert.deepEqual(delayedReceipt.reason_codes,['NEEDS_REVIEW']);
 assert.equal((await post('reports',{...fresh,client_event_id:randomUUID()}).expect(201)).body.hazard_id,second.hazard_id);
 assert.equal((await post('reports',{...fresh,client_event_id:randomUUID(),heading_deg:225}).expect(201)).body.hazard_id,null);
 stage='parallel roads';
 const nearby=async extra=>(await post('reports',{...fresh,client_event_id:randomUUID(),...extra}).expect(201)).body;
 const along={longitude:106.80158,latitude:10.88158};
 const parallel={longitude:106.80158,latitude:10.88142};
 assert.equal((await nearby({position:along})).hazard_id,second.hazard_id);
 for(const extra of [{position:parallel},{position:along,accuracy_m:9},{heading_deg:null}]){
   const receipt=await nearby(extra);
   assert.equal(receipt.hazard_id,null);
   assert.equal(receipt.eligibility,'needs_review');
   assert.deepEqual(receipt.reason_codes,['NEEDS_REVIEW']);
 }
 const poorAnchor={longitude:106.8019,latitude:10.8819};
 assert.ok((await nearby({position:poorAnchor,accuracy_m:15})).hazard_id);
 assert.equal((await nearby({position:poorAnchor})).hazard_id,null);
 await post('reports',{...fresh,client_event_id:randomUUID(),position:{longitude:0,latitude:0}}).expect(422);
 const stale=(await post('reports',{...fresh,client_event_id:randomUUID(),observed_at:'2020-01-01T00:00:00Z'}).expect(201)).body;
 assert.deepEqual(stale.reason_codes,['STALE_OBSERVATION']);
 stage='decay';
 await db.query('RESET ROLE');await db.query("UPDATE public.hazards SET expires_at=now()-interval '1 second' WHERE hazard_id=$1",[second.hazard_id]);await commitChecks();
 await db.query('SET LOCAL ROLE streeteye_backend');await db.query('SELECT streeteye_private.decay_batch()');await commitChecks();
 assert.equal((await api.get('/api/v1/hazards/'+second.hazard_id+'?data_mode=demo').expect(200)).body.status,'expired');
 assert.ok(!(await snapshot()).hazards.some(h=>h.hazard_id===second.hazard_id));
 const expiredObservation={...fresh,client_event_id:randomUUID(),observed_at:new Date(Date.now()-60000).toISOString()};
 const expiredAck=(await post('reports',expiredObservation).expect(201)).body;
 assert.equal(expiredAck.hazard_id,null);
 assert.deepEqual(expiredAck.reason_codes,['NEEDS_REVIEW']);
 stage='type correction';
 // Points 44 m apart near the dhqg south edge, away from seed hazards and the reports above.
 actor=ids[0];
 const asAdmin=async body=>{await db.query('RESET ROLE');try{const result=await body();await commitChecks();return result;}finally{await db.query('SET LOCAL ROLE streeteye_backend');}};
 const quick=longitude=>({source:'manual',classification_method:'timeout',hazard_type:'unknown',data_mode:'demo',client_event_id:randomUUID(),
   observed_at:new Date().toISOString(),position:{longitude,latitude:10.878},accuracy_m:4,heading_deg:45});
 const patch=(id,hazard_type)=>api.patch('/api/v1/reports/'+id).set(auth).send({hazard_type});
 const readOwn=async id=>{const body=(await api.get('/api/v1/reports/'+id).set(auth).expect(200)).body;assert.ok(validate('Report')(body));return body;};
 const unknownReport=quick(106.8025);
 const unknownAck=(await post('reports',unknownReport).expect(201)).body;
 assert.equal(unknownAck.eligibility,'eligible');assert.ok(unknownAck.hazard_id);
 const unknownHazard=unknownAck.hazard_id;
 let mine=await readOwn(unknownAck.report_id);
 assert.equal(mine.classification.hazard_type,'unknown');
 assert.equal(Date.parse(mine.classification.editable_until)-Date.parse(unknownAck.received_at),policy.experimental.report_type_edit_window_seconds*1000);
 const corrected=await patch(unknownAck.report_id,'pothole').expect(200);
 assert.ok(validate('ReportClassification')(corrected.body));
 assert.equal(corrected.headers['idempotency-replayed'],'false');
 assert.deepEqual([corrected.body.hazard_type,corrected.body.original_hazard_type,corrected.body.hazard_id,corrected.body.eligibility,corrected.body.editable_until],
   ['pothole','unknown',unknownHazard,'eligible',null]);
 const retyped=(await api.get('/api/v1/hazards/'+unknownHazard+'?data_mode=demo').expect(200)).body;
 assert.equal(retyped.hazard_type,'pothole');
 assert.equal(Date.parse(retyped.expires_at)-Date.parse(retyped.last_observed_at),7*86400000);
 assert.equal((await patch(unknownAck.report_id,'pothole').expect(200)).headers['idempotency-replayed'],'true');
 assert.equal((await patch(unknownAck.report_id,'flood').expect(409)).body.error.code,'REPORT_ALREADY_CLASSIFIED');
 assert.deepEqual((await post('reports',unknownReport).expect(200)).body,unknownAck);
 mine=await readOwn(unknownAck.report_id);
 assert.deepEqual([mine.classification.hazard_type,mine.observation.hazard_type],['pothole','unknown']);
 assert.deepEqual(mine.receipt,unknownAck);
 assert.equal((await patch(rid,'pothole').expect(409)).body.error.code,'REPORT_ALREADY_CLASSIFIED');
 actor=ids[1];await patch(unknownAck.report_id,'pothole').expect(404);actor=ids[0];
 const expiredEdit=(await post('reports',quick(106.8021)).expect(201)).body;
 await asAdmin(()=>db.query("UPDATE public.reports SET received_at=received_at-interval '31 minutes' WHERE report_id=$1",[expiredEdit.report_id]));
 assert.equal((await patch(expiredEdit.report_id,'flood').expect(409)).body.error.code,'EDIT_WINDOW_CLOSED');
 // A hazard with other supporting reports keeps its type; the corrected report leaves it for review.
 const shared=(await post('reports',quick(106.8017)).expect(201)).body;
 await asAdmin(()=>db.query(`INSERT INTO public.reports(contributor_id,hazard_id,client_event_id,payload_hash,data_mode,source,classification_method,
   position,accuracy_m,observed_at_raw,observed_at,eligibility) SELECT $1,hazard_id,$2,'smoke','demo','manual','chosen',position,accuracy_m,
   observed_at,observed_at,'eligible' FROM public.reports WHERE report_id=$3`,[ids[1],randomUUID(),shared.report_id]));
 const detached=(await patch(shared.report_id,'roadwork').expect(200)).body;
 assert.deepEqual([detached.hazard_type,detached.hazard_id,detached.eligibility],['roadwork',null,'needs_review']);
 assert.equal((await api.get('/api/v1/hazards/'+shared.hazard_id+'?data_mode=demo').expect(200)).body.hazard_type,'unknown');
 await asAdmin(async()=>{
   const changes=await db.query('SELECT hazard_action FROM public.report_type_changes WHERE contributor_id=$1 ORDER BY changed_at',[ids[0]]);
   assert.deepEqual(changes.rows.map(r=>r.hazard_action),['retyped','detached']);
   await db.query('SAVEPOINT append_only');
   await assert.rejects(db.query("UPDATE public.report_type_changes SET to_type='flood'"),e=>e.code==='55000');
   await db.query('ROLLBACK TO SAVEPOINT append_only');
 });
 stage='photo moderation';
 const evidencePhoto=await sharp({create:{width:4,height:4,channels:3,background:'blue'}}).jpeg().toBuffer();
 await api.post('/api/v1/reports/'+unknownAck.report_id+'/photos').set(auth).set('Idempotency-Key',randomUUID()).type('image/jpeg').send(evidencePhoto).expect(201);
 const queue=()=>api.get('/api/v1/moderation/photos?limit=100').set(auth);
 await queue().expect(403);
 // Express trusts the role it resolved; the SQL functions check the DB role again.
 actor=ids[2];roles[actor]='maintainer';
 await queue().expect(403);
 await asAdmin(()=>db.query("UPDATE public.contributors SET role='maintainer' WHERE contributor_id=$1",[actor]));
 const pending=(await queue().expect(200)).body;
 assert.ok(validate('ModerationQueue')(pending));
 const item=pending.items.find(i=>i.report_id===unknownAck.report_id);
 assert.ok(item);assert.equal(item.hazard_type,'pothole');
 await api.get(item.url).set(auth).expect(200).expect('Content-Type',/webp/);
 const decide=(decision,reason)=>api.post(item.url+'/decision').set(auth).send(reason?{decision,reason}:{decision});
 const approved=await decide('approved').expect(200);
 assert.ok(validate('ModerationDecision')(approved.body));
 assert.equal(approved.headers['idempotency-replayed'],'false');
 assert.equal((await decide('approved').expect(200)).headers['idempotency-replayed'],'true');
 const shown=(await api.get('/api/v1/hazards/'+unknownHazard+'?data_mode=demo').expect(200)).body.photos;
 assert.equal(shown.length,1);
 await api.get(shown[0].url).expect(200);
 assert.ok(!(await queue().expect(200)).body.items.some(i=>i.report_id===unknownAck.report_id));
 await decide('rejected','Lộ biển số xe').expect(200);
 await api.get(shown[0].url).expect(404);
 actor=ids[0];
 assert.equal((await readOwn(unknownAck.report_id)).photos[0].moderation_status,'rejected');
 await asAdmin(async()=>{
   const history=(await db.query('SELECT from_status,to_status,actor_id,reason FROM public.photo_moderation_events WHERE report_id=$1 ORDER BY occurred_at',[unknownAck.report_id])).rows;
   assert.deepEqual(history.map(h=>h.from_status+'>'+h.to_status),['pending>approved','approved>rejected']);
   assert.ok(history.every(h=>h.actor_id===ids[2]));assert.equal(history[1].reason,'Lộ biển số xe');
 });
 stage='receipt evidence';
 await db.query('RESET ROLE');
 const evidence=await readFile(new URL('./report-evidence.sql',import.meta.url),'utf8');
 const check=async eventId=>(await db.query(evidence,[rid,eventId,'demo'])).rows[0];
 const stats=await check(report.client_event_id);
 assert.deepEqual([stats.reports,stats.receipts,stats.matches],[1,1,1]);
 assert.equal((await check(randomUUID())).matches,0);
 console.log('Passed: contribution API, offline SQLite restart, replay, Post-Ride confirmation, late observations, parallel roads, snapshot replacement, expiry, report type correction and photo moderation.');
}catch(e){console.error('Failed at',stage,e.message);process.exitCode=1;}
finally{await db.query('ROLLBACK');await db.end();}
