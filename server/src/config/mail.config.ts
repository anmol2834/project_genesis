import { registerAs } from '@nestjs/config';

export const mailConfig = registerAs('mail', () => {
  const smtpHost = process.env.SMTP_HOST?.trim() || undefined;
  const rawProvider = process.env.MAIL_PROVIDER?.trim().toLowerCase();
  const provider = (
    rawProvider === 'smtp' || rawProvider === 'console'
      ? rawProvider
      : smtpHost
        ? 'smtp'
        : 'console'
  ) as 'smtp' | 'console';

  const port = Number(process.env.SMTP_PORT ?? 587);

  return {
    provider,
    from: process.env.MAIL_FROM?.trim() || 'ProxiPilot <noreply@proxipilot.local>',
    smtpHost,
    smtpPort: Number.isFinite(port) && port > 0 ? port : 587,
    smtpSecure: (process.env.SMTP_SECURE ?? 'false') === 'true',
    smtpUser: process.env.SMTP_USER?.trim() || undefined,
    smtpPass: process.env.SMTP_PASS || undefined,
  };
});

export type MailConfig = ReturnType<typeof mailConfig>;
