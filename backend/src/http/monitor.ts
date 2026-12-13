import type { RequestHandler } from 'express';
import spec from '../docs/openapi.json' with { type: 'json' };
import type { Logger } from '../shared/logger.js';

// Derive low-cardinality names from the public contract. Never copy paths or client input into logs.
const operations=Object.entries(spec.paths).flatMap(([path,verbs])=>
  Object.entries(verbs).map(([method,operation])=>({
    method:method.toUpperCase(), name:operation.operationId,
    pattern:new RegExp('^'+path.replace(/\{[^}]+\}/g,'[^/]+')+'/?$','i'),
  })));

export function monitor(log: Logger): RequestHandler {
  return (req,res,next)=>{
    const start=performance.now();
    const path=req.path;
    const operation=operations.find(o=>o.method===req.method && o.pattern.test(path))?.name??'other';
    let recorded=false;
    function record(aborted:boolean){
      if(recorded) return;
      recorded=true;
      log('http.request',{
        requestId:res.locals.requestId,
        operation,
        status:aborted?null:res.statusCode,
        durationMs:Math.round(performance.now()-start),
        aborted,
        replay:res.getHeader('Idempotency-Replayed')==='true',
        errorCode:res.locals.errorCode??null,
      });
    }
    res.once('finish',()=>record(false));
    res.once('close',()=>record(!res.writableFinished));
    next();
  };
}
