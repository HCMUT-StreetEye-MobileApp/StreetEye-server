import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { z } from 'zod';
import { parseEnv } from '../config/env.js';
import { connectionSettings } from './database.js';
import { migrationUrl } from './migrations.js';

// Admin machine only (DIRECT_URL). Calls the same SQL functions as /api/v1/moderation,
// so the maintainer check and the moderation history are identical.
const usage = `Usage: npm run moderation -- <command>
  promote CONTRIBUTOR_ID            grant role=maintainer (read the ID from GET /api/v1/me)
  demote CONTRIBUTOR_ID             back to role=rider
  list [pending|approved|rejected] [LIMIT]
  show REPORT_ID PHOTO_NO [FILE]    save the WebP for review
  approve REPORT_ID PHOTO_NO [REASON]
  reject REPORT_ID PHOTO_NO [REASON]   on an approved photo this revokes it
approve, reject, list and show act as MODERATOR_ID, an active maintainer contributor ID.`;

class UsageError extends Error {}
const id = (value: string | undefined, name: string) => {
  if (!z.uuid().safeParse(value).success) throw new UsageError(`${name} must be a UUID.\n${usage}`);
  return value!.toLowerCase();
};
const photo = (value: string | undefined) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new UsageError(`PHOTO_NO must be 1-20.\n${usage}`);
  return n;
};

async function main() {
  const [command, first, second, third] = process.argv.slice(2);
  if (!command || command === 'help') { console.log(usage); return; }
  const config = parseEnv(process.env);
  const db = new Client({ ...connectionSettings(config, migrationUrl(config)), application_name: 'streeteye-moderation-cli' });
  db.on('error', () => {});
  await db.connect();
  try {
    if (command === 'promote' || command === 'demote') {
      const contributor = id(first, 'CONTRIBUTOR_ID');
      const role = command === 'promote' ? 'maintainer' : 'rider';
      const result = await db.query('UPDATE public.contributors SET role=$2 WHERE contributor_id=$1 AND disabled_at IS NULL RETURNING contributor_id', [contributor, role]);
      if (!result.rowCount) throw new UsageError('No active contributor with that ID. Open the app once so GET /api/v1/me provisions it.');
      console.log({ contributor_id: contributor, role });
      return;
    }
    const actor = id(process.env.MODERATOR_ID?.trim(), 'MODERATOR_ID');
    if (command === 'list') {
      const status = first ?? 'pending';
      if (!['pending', 'approved', 'rejected'].includes(status)) throw new UsageError(usage);
      const limit = second === undefined ? 50 : Number(second);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError('LIMIT must be 1-100.');
      const { rows } = await db.query('SELECT streeteye_private.moderation_queue($1,$2,$3,$4) items', [actor, config.DATA_MODE, status, limit]);
      const items = rows[0].items as Record<string, unknown>[];
      console.table(items.map(({ report_id, photo_no, uploaded_at, hazard_type, hazard_status, moderation_status }) =>
        ({ report_id, photo_no, uploaded_at, hazard_type, hazard_status, moderation_status })));
      console.log(`${items.length} ${status} photo(s) in ${config.DATA_MODE}.`);
      return;
    }
    const report = id(first, 'REPORT_ID'), n = photo(second);
    if (command === 'show') {
      const { rows } = await db.query('SELECT * FROM streeteye_private.moderation_photo($1,$2,$3,$4)', [actor, report, config.DATA_MODE, n]);
      if (!rows[0]) throw new UsageError('Photo unavailable in DATA_MODE.');
      const file = third ?? join(tmpdir(), 'streeteye-moderation', `${report}-${n}.webp`);
      if (!third) await mkdir(join(tmpdir(), 'streeteye-moderation'), { recursive: true });
      await writeFile(file, rows[0].content as Buffer);
      console.log(`Saved ${file}`);
      return;
    }
    if (command !== 'approve' && command !== 'reject') throw new UsageError(usage);
    const { rows } = await db.query('SELECT streeteye_private.moderate_photo($1,$2,$3,$4,$5,$6) result',
      [actor, report, config.DATA_MODE, n, command === 'approve' ? 'approved' : 'rejected', third ?? null]);
    const { replay, body } = rows[0].result as { replay: boolean; body: object };
    console.log({ ...body, unchanged: replay });
  } finally { await db.end(); }
}

main().catch((error: unknown) => {
  const code = (error as { code?: string }).code;
  const message = error instanceof UsageError ? error.message
    : code === 'SE403' ? 'MODERATOR_ID is not an active maintainer. Run promote first.'
    : code === 'SE404' ? 'Photo unavailable in DATA_MODE.'
    : error instanceof Error && error.message.startsWith('Invalid environment:') ? error.message
    : 'Moderation command failed. Check DIRECT_URL, TLS CA and that migration 010 is applied.';
  console.error(message);
  process.exitCode = 1;
});
