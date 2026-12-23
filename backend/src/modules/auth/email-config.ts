import { z } from 'zod';

// Supabase Auth email settings for OTP sign-in and guest -> email linking (A4-A10).
// Used by the admin CLI only. The API server never holds these credentials.
const blank = (value: unknown) => typeof value === 'string' && value.trim() === '' ? undefined : value;
const required = z.preprocess(blank, z.string().trim().min(1));
export const emailEnvSchema = z.object({
  SUPABASE_URL: z.url().refine((value) => /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(value), 'Use https://<project-ref>.supabase.co'),
  SUPABASE_ACCESS_TOKEN: required,
  SMTP_HOST: required,
  SMTP_PORT: z.preprocess(blank, z.coerce.number().int().refine((port) => [25, 465, 587, 2525].includes(port), 'Use 465, 587, 2525 or 25').default(587)),
  SMTP_USER: required,
  SMTP_PASS: required,
  SMTP_ADMIN_EMAIL: z.preprocess(blank, z.email()),
  SMTP_SENDER_NAME: z.preprocess(blank, z.string().trim().min(1).max(100).default('StreetEye')),
  // Supabase keeps 2/hour after an API SMTP change until this is set (Dashboard sets 30).
  AUTH_EMAIL_RATE_LIMIT: z.preprocess(blank, z.coerce.number().int().min(1).max(1000).default(30)),
  AUTH_OTP_EXPIRY_SECONDS: z.preprocess(blank, z.coerce.number().int().min(60).max(3600).default(600)),
});
export type EmailEnv = z.infer<typeof emailEnvSchema>;

export const projectRef = (url: string) => new URL(url).hostname.split('.')[0]!;

const page = (title: string, intro: string, minutes: number) => `<h2>${title}</h2>
<p>${intro}</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">{{ .Token }}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này. Nếu bạn không yêu cầu, hãy bỏ qua email.</p>`;

// Code only, no link: a link would sign the user in inside a browser instead of the app.
export function emailTemplates(otpSeconds: number) {
  const minutes = Math.max(1, Math.round(otpSeconds / 60));
  return {
    mailer_otp_exp: otpSeconds,
    mailer_otp_length: 6,
    // signInWithOtp for an existing account (new device, after logout).
    mailer_subjects_magic_link: 'Mã đăng nhập StreetEye',
    mailer_templates_magic_link_content: page('Mã đăng nhập StreetEye', 'Nhập mã sau trong ứng dụng StreetEye để đăng nhập:', minutes),
    // updateUser({ email }) from a guest session: links the email to the same user ID.
    mailer_subjects_email_change: 'Xác nhận email cho StreetEye',
    mailer_templates_email_change_content: page('Xác nhận email', 'Nhập mã sau trong ứng dụng để gắn {{ .NewEmail }} với tài khoản StreetEye hiện tại:', minutes),
    // signInWithOtp that creates a new account (shouldCreateUser: true).
    mailer_subjects_confirmation: 'Mã xác nhận StreetEye',
    mailer_templates_confirmation_content: page('Mã xác nhận StreetEye', 'Nhập mã sau trong ứng dụng StreetEye để xác nhận email:', minutes),
  };
}

export function smtpSettings(env: EmailEnv) {
  return {
    external_email_enabled: true,
    mailer_autoconfirm: false,
    mailer_secure_email_change_enabled: true,
    smtp_admin_email: env.SMTP_ADMIN_EMAIL,
    smtp_host: env.SMTP_HOST,
    smtp_port: String(env.SMTP_PORT),
    smtp_user: env.SMTP_USER,
    smtp_pass: env.SMTP_PASS,
    smtp_sender_name: env.SMTP_SENDER_NAME,
    rate_limit_email_sent: env.AUTH_EMAIL_RATE_LIMIT,
  };
}

export const redact = <T extends Record<string, unknown>>(settings: T) =>
  Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, key === 'smtp_pass' ? '<redacted>' : value]));

// Readiness of the live Auth config. Never returns secret values.
export function auditAuthConfig(config: Record<string, unknown>) {
  const token = (field: string) => typeof config[field] === 'string' && (config[field] as string).includes('{{ .Token }}');
  const problems: string[] = [];
  if (config.external_anonymous_users_enabled !== true) problems.push('Anonymous sign-ins are off: guest sessions (POST /auth/v1/signup) fail.');
  if (config.external_email_enabled !== true) problems.push('Email provider is off.');
  if (config.mailer_autoconfirm === true) problems.push('Confirm email is off: linking an email would not prove ownership.');
  if (!config.smtp_host) problems.push('Custom SMTP is not set: built-in email only reaches organization members, 2 emails/hour.');
  if (typeof config.rate_limit_email_sent !== 'number' || config.rate_limit_email_sent < 10) problems.push('rate_limit_email_sent is below 10/hour.');
  for (const [field, name] of [['mailer_templates_magic_link_content', 'Magic link'], ['mailer_templates_email_change_content', 'Change email'],
    ['mailer_templates_confirmation_content', 'Confirm signup']] as const) {
    if (!token(field)) problems.push(`${name} template has no {{ .Token }}: the app cannot read a 6-digit code.`);
  }
  return {
    summary: {
      anonymous_sign_ins: config.external_anonymous_users_enabled ?? null,
      email_provider: config.external_email_enabled ?? null,
      confirm_email: config.mailer_autoconfirm === undefined ? null : config.mailer_autoconfirm !== true,
      smtp_host: config.smtp_host ?? null, smtp_port: config.smtp_port ?? null,
      smtp_admin_email: config.smtp_admin_email ?? null, smtp_sender_name: config.smtp_sender_name ?? null,
      rate_limit_email_sent: config.rate_limit_email_sent ?? null,
      otp_expiry_seconds: config.mailer_otp_exp ?? null, otp_length: config.mailer_otp_length ?? null,
      secure_email_change: config.mailer_secure_email_change_enabled ?? null,
    },
    problems,
  };
}
