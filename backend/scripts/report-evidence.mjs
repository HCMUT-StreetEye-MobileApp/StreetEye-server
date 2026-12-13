import 'dotenv/config';
import { Client } from 'pg';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { parseEnv } from '../dist/config/env.js';
import { connectionSettings } from '../dist/db/database.js';
import { migrationUrl } from '../dist/db/migrations.js';

async function verify(){
  const [reportId,eventId]=z.tuple([z.uuid(),z.uuid()]).parse(process.argv.slice(2));
  const cfg=parseEnv(process.env);
  const sql=await readFile(new URL('./report-evidence.sql',import.meta.url),'utf8');
  const db=new Client(connectionSettings(cfg,migrationUrl(cfg)));
  db.on('error',()=>{});
  try {
    await db.connect();
    await db.query('BEGIN READ ONLY');
    const {rows:[summary]}=await db.query(sql,[reportId,eventId,cfg.DATA_MODE]);
    await db.query('ROLLBACK');
    const matched=summary.reports===1 && summary.receipts===1 && summary.matches===1;
    console.log(JSON.stringify({dataMode:cfg.DATA_MODE,matched,...summary}));
    if(!matched)process.exitCode=1;
  }finally{await db.end();}
}
verify().catch(()=>{
  console.error('Expected report UUID and event UUID. Check DB settings and build before running.');
  process.exitCode=1;
});
