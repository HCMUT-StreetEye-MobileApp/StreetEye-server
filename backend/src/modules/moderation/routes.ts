import { Router } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { AppError } from '../../http/errors.js';
import { createValidator } from '../../contracts/validation.js';
import { requireAuth, requireRoles, authenticatedContributor } from '../auth/auth.middleware.js';
import type { AuthDependencies } from '../auth/auth.types.js';

const queryValidator=createValidator(true), bodyValidator=createValidator();
const invalid=(message:string)=>new AppError(422,'INVALID_REQUEST',message);
const missing=()=>new AppError(404,'NOT_FOUND','Resource not found.');
function uuid(input:unknown){
  if(typeof input!=='string'||!z.uuid().safeParse(input).success) throw invalid('Expected a UUID.');
  return input.toLowerCase();
}
function photoNo(input:unknown){
  const n=Number(input);
  if(!Number.isInteger(n)||n<1||n>20) throw missing();
  return n;
}

// C8/C18: maintainers review private evidence before it becomes public.
// Express checks the role from the DB. The SQL functions check it again.
export function moderationRoutes(auth:AuthDependencies,pool:Pick<Pool,'query'>|undefined,mode:string){
  const router=Router(), guard=[requireAuth(auth),requireRoles('maintainer')];
  async function query(sql:string,args:unknown[]){
    try {if(!pool) throw Error(); return (await pool.query(sql,args)).rows[0];}
    catch(e){
      switch((e as {code?:string}).code){
        case 'SE403':throw new AppError(403,'FORBIDDEN','Insufficient permissions.');
        case 'SE404':throw missing();
        case '22023':throw invalid('Invalid moderation request.');
        default:throw new AppError(503,'SERVICE_UNAVAILABLE','Moderation database unavailable.');
      }
    }
  }
  router.get('/moderation/photos',...guard,async(req,res)=>{
    const input:Record<string,unknown>={...req.query};
    if(!queryValidator('ModerationQueueQuery')(input)) throw invalid('Invalid query parameters.');
    const status=(input.status as string|undefined)??'pending', limit=(input.limit as number|undefined)??50;
    const {result}=await query('SELECT streeteye_private.moderation_queue($1,$2,$3,$4) result',[authenticatedContributor(res).contributor_id,mode,status,limit]);
    res.json({data_mode:mode,status,items:result});
  });
  router.get('/moderation/photos/:id/:no',...guard,async(req,res)=>{
    const n=photoNo(req.params.no);
    const row=await query('SELECT * FROM streeteye_private.moderation_photo($1,$2,$3,$4)',[authenticatedContributor(res).contributor_id,uuid(req.params.id),mode,n]);
    if(!row) throw missing();
    res.type(row.mime).send(row.content);
  });
  router.post('/moderation/photos/:id/:no/decision',...guard,async(req,res)=>{
    if(!req.is('application/json')) throw new AppError(415,'UNSUPPORTED_MEDIA_TYPE','Expected JSON.');
    const rid=uuid(req.params.id), n=photoNo(req.params.no);
    const body=req.body as {decision:string,reason?:string};
    if(!bodyValidator('ModerationDecisionRequest')(body)) throw invalid('Expected decision approved or rejected.');
    const {result}=await query('SELECT streeteye_private.moderate_photo($1,$2,$3,$4,$5,$6) result',
      [authenticatedContributor(res).contributor_id,rid,mode,n,body.decision,body.reason??null]);
    res.set('Idempotency-Replayed',String(result.replay)).json(result.body);
  });
  return router;
}
