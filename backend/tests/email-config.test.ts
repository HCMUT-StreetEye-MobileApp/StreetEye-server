import test from 'node:test';
import assert from 'node:assert/strict';
import { auditAuthConfig, emailEnvSchema, emailTemplates, projectRef, redact, smtpSettings } from '../src/modules/auth/email-config.js';

const env = { SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SUPABASE_ACCESS_TOKEN: 'sbp_private_token',
  SMTP_HOST: 'smtp.example.com', SMTP_USER: 'mailer', SMTP_PASS: 'private_smtp_password', SMTP_ADMIN_EMAIL: 'no-reply@example.com' };

test('OTP templates carry a 6-digit code and no sign-in link', () => {
  const templates = emailTemplates(600);
  assert.equal(templates.mailer_otp_exp, 600);
  assert.equal(templates.mailer_otp_length, 6);
  for (const field of ['mailer_templates_magic_link_content', 'mailer_templates_email_change_content', 'mailer_templates_confirmation_content'] as const) {
    assert.match(templates[field], /\{\{ \.Token \}\}/);
    assert.doesNotMatch(templates[field], /ConfirmationURL|TokenHash|href=/);
    assert.match(templates[field], /10 phút/);
  }
  assert.match(templates.mailer_templates_email_change_content, /\{\{ \.NewEmail \}\}/);
});

test('SMTP settings use API types, keep confirmation on and redact the password', () => {
  const parsed = emailEnvSchema.parse(env);
  assert.equal(projectRef(parsed.SUPABASE_URL), 'abcdefghijklmnopqrst');
  const smtp = smtpSettings(parsed);
  assert.equal(smtp.smtp_port, '587');
  assert.equal(smtp.rate_limit_email_sent, 30);
  assert.equal(smtp.mailer_autoconfirm, false);
  assert.equal(smtp.smtp_sender_name, 'StreetEye');
  assert.doesNotMatch(JSON.stringify(redact(smtp)), /private_smtp_password/);
});

test('email environment errors name fields without echoing secrets', () => {
  const result = emailEnvSchema.safeParse({ ...env, SMTP_ADMIN_EMAIL: 'not-an-email', SMTP_PORT: '8080', SUPABASE_URL: 'https://example.com' });
  assert.equal(result.success, false);
  const message = JSON.stringify(result.error!.issues);
  assert.match(message, /SMTP_ADMIN_EMAIL/); assert.match(message, /SMTP_PORT/); assert.match(message, /SUPABASE_URL/);
  assert.doesNotMatch(message, /private_smtp_password|sbp_private_token/);
});

test('audit lists every blocker of the default Supabase setup and passes a configured one', () => {
  const defaults = auditAuthConfig({ external_anonymous_users_enabled: true, external_email_enabled: true, mailer_autoconfirm: false,
    smtp_host: null, rate_limit_email_sent: 2, mailer_templates_magic_link_content: '<a href="{{ .ConfirmationURL }}">Log In</a>' });
  assert.equal(defaults.problems.length, 5);
  assert.ok(defaults.problems.some((p) => p.startsWith('Custom SMTP')));
  const ready = auditAuthConfig({ external_anonymous_users_enabled: true,
    ...smtpSettings(emailEnvSchema.parse(env)), smtp_pass: 'hidden', ...emailTemplates(600) });
  assert.deepEqual(ready.problems, []);
  assert.doesNotMatch(JSON.stringify(ready.summary), /private_smtp_password|hidden/);
});
