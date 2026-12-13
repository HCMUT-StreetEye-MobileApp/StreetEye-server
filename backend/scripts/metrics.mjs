import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
const {paths}=JSON.parse(await readFile(new URL('../src/docs/openapi.json',import.meta.url),'utf8'));
const allowed=new Set(Object.values(paths).flatMap(verbs=>Object.values(verbs).map(v=>v.operationId)));
const rows=new Map();
let ignored=0;
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  if(!line.includes('http.request'))continue;
  let data;
  try {data=JSON.parse(line.slice(line.indexOf('{')));}catch{ignored++;continue;}
  const {event,operation,status,durationMs,aborted,replay}=data;
  if(event!=='http.request'||!allowed.has(operation)||!Number.isFinite(durationMs)||durationMs<0
    ||typeof aborted!=='boolean'||(!aborted&&(!Number.isInteger(status)||status<100||status>599))){ignored++;continue;}
  const row=rows.get(operation)??{operation,total:0,aborted:0,replayed:0,http4xx:0,http5xx:0,statuses:{},times:[]};
  rows.set(operation,row);
  row.total++;
  if(aborted){row.aborted++;continue;}
  if(status>=500)row.http5xx++;
  else if(status>=400)row.http4xx++;
  if(replay===true)row.replayed++;
  row.statuses[status]=(row.statuses[status]??0)+1;
  row.times.push(durationMs);
}
const operations=Array.from(rows.values(),({times,...row})=>{
  times.sort((a,b)=>a-b);
  return {...row,completed:times.length,p95Ms:times[Math.ceil(times.length*0.95)-1]??null};
});
console.log(JSON.stringify({ignored,operations},null,2));
