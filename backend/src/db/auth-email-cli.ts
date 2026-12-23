import 'dotenv/config';
import { z } from 'zod';
import { auditAuthConfig, emailEnvSchema, emailTemplates, projectRef, redact, smtpSettings } from '../modules/auth/email-config.js';

// Admin machine only. SUPABASE_ACCESS_TOKEN is a personal token with access to the whole
// Supabase account: keep it in the local .env, never in Render or the APK.
const usage = `Usage: npm run auth:email -- <check|plan|apply>
  check  read the live Auth config and list what blocks OTP email (needs SUPABASE_URL, SUPABASE_ACCESS_TOKEN)
  plan   print the settings apply would send, password redacted (default)
  apply  set custom SMTP, the email rate limit, then the OTP templates`;

class CliError extends Error {}
async function management(path: string, token: string, init: RequestInit = {}) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${path}`, { ...init, redirect: 'error',
    signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const detail = typeof body.message === 'string' ? body.message.slice(0, 300) : '';
    throw new CliError(`Supabase Management API ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  return body;
}

async function check(url: string, token: string) {
  const report = auditAuthConfig(await management(`${projectRef(url)}/config/auth`, token));
  console.log(JSON.stringify(report.summary, null, 2));
  if (report.problems.length) {
    console.log('Not ready for OTP email:'); for (const problem of report.problems) console.log(`- ${problem}`);
    process.exitCode = 1;
  } else console.log('Ready: custom SMTP, confirmation and code-only templates are set.');
}

async function main() {
  const command = process.argv[2] ?? 'plan';
  if (!['check', 'plan', 'apply'].includes(command)) throw new CliError(usage);
  if (command === 'check') {
    const env = emailEnvSchema.pick({ SUPABASE_URL: true, SUPABASE_ACCESS_TOKEN: true }).safeParse(process.env);
    if (!env.success) throw new CliError(`Invalid environment: ${env.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')}`);
    return check(env.data.SUPABASE_URL, env.data.SUPABASE_ACCESS_TOKEN);
  }
  const parsed = emailEnvSchema.safeParse(process.env);
  if (!parsed.success) throw new CliError(`Invalid environment: ${parsed.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')}`);
  const env = parsed.data, smtp = smtpSettings(env), templates = emailTemplates(env.AUTH_OTP_EXPIRY_SECONDS);
  if (command === 'plan') {
    console.log(JSON.stringify({ project: projectRef(env.SUPABASE_URL), smtp: redact(smtp), templates }, null, 2));
    console.log('Nothing changed. Run apply to send these settings.');
    return;
  }
  const path = `${projectRef(env.SUPABASE_URL)}/config/auth`;
  // SMTP first: on the Free plan, templates are locked while the built-in email service is in use.
  await management(path, env.SUPABASE_ACCESS_TOKEN, { method: 'PATCH', body: JSON.stringify(smtp) });
  console.log('Custom SMTP and email rate limit saved.');
  await management(path, env.SUPABASE_ACCESS_TOKEN, { method: 'PATCH', body: JSON.stringify(templates) });
  console.log('OTP templates saved.');
  await check(env.SUPABASE_URL, env.SUPABASE_ACCESS_TOKEN);
}

main().catch((error: unknown) => {
  console.error(error instanceof CliError || error instanceof z.ZodError ? error.message
    : error instanceof Error && /timeout|fetch/i.test(error.message) ? 'Supabase Management API unreachable.' : 'Auth email command failed.');
  process.exitCode = 1;
});
