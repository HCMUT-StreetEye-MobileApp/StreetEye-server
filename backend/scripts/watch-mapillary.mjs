// Run on a trusted maintainer machine only. The deployed API never receives these credentials.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cli=fileURLToPath(new URL('../src/db/mapillary-cli.ts',import.meta.url));
do {
  const child=spawn(process.execPath,['--import','tsx',cli,'refresh'],{stdio:'inherit',windowsHide:true});
  const [code]=await once(child,'exit');
  if(process.argv.includes('--once')){
    process.exitCode=code??1;
    break;
  }
  if(code!==0) console.error('Mapillary refresh failed. Next attempt in 10 minutes.');
  await delay(10*60*1000);
} while(true);
