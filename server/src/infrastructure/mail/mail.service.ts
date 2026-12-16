import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import { apiError } from '../../common/utils/api-error.js';
import type { MailConfig } from '../../config/mail.config.js';
import type { InvitableRole } from '../database/schema/core.schema.js';

export type MailDeliveryChannel = 'email' | 'dev_log';

export interface CapturedTestEmail {
  kind: 'workspace_invitation';
  to: string;
  subject: string;
  text: string;
  inviteUrl: string;
  sentAt: Date;
}

const MAX_TEST_OUTBOX = 200;

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private readonly testOutbox: CapturedTestEmail[] = [];

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {}

  private get mailCfg(): MailConfig {
    return this.configService.getOrThrow<MailConfig>('mail');
  }

  private get nodeEnv(): string {
    return this.configService.get<string>('app.nodeEnv', 'development');
  }

  get isSmtpActive(): boolean {
    const cfg = this.mailCfg;
    return cfg.provider === 'smtp' && Boolean(cfg.smtpHost);
  }

  private getTransporter(): Transporter {
    if (this.transporter) return this.transporter;
    const cfg = this.mailCfg;
    if (!cfg.smtpHost) {
      throw apiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'mail_unavailable',
        'Email delivery is not configured on this server',
      );
    }

    this.transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      ...(cfg.smtpUser && cfg.smtpPass
        ? {
            auth: {
              user: cfg.smtpUser,
              pass: cfg.smtpPass,
            },
          }
        : {}),
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 10_000,
    });
    return this.transporter;
  }

  private recordTestMessage(entry: CapturedTestEmail): void {
    if (this.nodeEnv !== 'test') return;
    this.testOutbox.push(entry);
    if (this.testOutbox.length > MAX_TEST_OUTBOX) {
      this.testOutbox.shift();
    }
  }

  /** Exposed exclusively for automated tests running under NODE_ENV=test. */
  getTestOutbox(email?: string): CapturedTestEmail[] {
    if (this.nodeEnv !== 'test') return [];
    const normalized = email?.trim().toLowerCase();
    return normalized
      ? this.testOutbox.filter((msg) => msg.to === normalized)
      : [...this.testOutbox];
  }

  clearTestOutbox(): void {
    if (this.nodeEnv === 'test') {
      this.testOutbox.length = 0;
    }
  }

  async sendWorkspaceInvitation(input: {
    to: string;
    workspaceName: string;
    role: InvitableRole;
    inviterName?: string | null;
    inviterEmail?: string | null;
    inviteUrl: string;
    expiresAt: Date;
  }): Promise<{ delivery: MailDeliveryChannel; messageId?: string }> {
    const cfg = this.mailCfg;
    const actorLabel =
      input.inviterName?.trim() || input.inviterEmail?.trim() || 'A workspace administrator';
    const roleLabel = input.role === 'admin' ? 'Admin' : 'Member';
    const expiresLabel = input.expiresAt.toUTCString();
    const subject = `Verify and join ${input.workspaceName} on ProxiPilot`;

    const text = [
      `Hi,`,
      ``,
      `${actorLabel} invited you (${input.to}) to join "${input.workspaceName}" as ${roleLabel} on ProxiPilot.`,
      ``,
      `Open your personal verification link to verify your account and join automatically:`,
      input.inviteUrl,
      ``,
      `Security notice:`,
      `- Only ${input.to} (verified via Cognito or Google sign-in) can accept this invitation.`,
      `- Never forward this link to anyone else.`,
      `- Link expires: ${expiresLabel}`,
    ].join('\n');

    const html = `
<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e5e7eb;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;border-bottom:1px solid #f3f4f6;">
          <div style="font-size:13px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#6d28d9;">ProxiPilot Workspace Invitation</div>
          <h1 style="margin:8px 0 0;font-size:20px;line-height:1.3;color:#111827;">Join ${escapeHtml(input.workspaceName)}</h1>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px;font-size:14px;line-height:1.6;color:#374151;">
          <p style="margin:0 0 14px;"><strong>${escapeHtml(actorLabel)}</strong> invited <strong>${escapeHtml(input.to)}</strong> to join <strong>${escapeHtml(input.workspaceName)}</strong> with the <strong>${roleLabel}</strong> role.</p>
          <p style="margin:0 0 22px;">Open your personal invitation link below to sign in or complete Cognito email verification and join automatically:</p>
          <p style="margin:0 0 24px;">
            <a href="${escapeHtml(input.inviteUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#6d28d9;color:#ffffff;font-weight:600;text-decoration:none;font-size:14px;">Verify Email &amp; Accept Invitation</a>
          </p>
          <div style="padding:12px 14px;border-radius:10px;background:#f9fafb;border:1px solid #e5e7eb;font-size:12px;color:#4b5563;">
            <strong>Security protections enabled:</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">
              <li>Bound strictly to <strong>${escapeHtml(input.to)}</strong> and single-use.</li>
              <li>Requires verified email ownership via Cognito or Google sign-in.</li>
              <li>Do not forward this link; nobody else can accept it.</li>
              <li>Expires ${escapeHtml(expiresLabel)}.</li>
            </ul>
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`.trim();

    if (!this.isSmtpActive) {
      if (this.nodeEnv === 'production') {
        throw apiError(
          HttpStatus.SERVICE_UNAVAILABLE,
          'mail_unavailable',
          'Email delivery is required in production',
        );
      }

      this.recordTestMessage({
        kind: 'workspace_invitation',
        to: input.to,
        subject,
        text,
        inviteUrl: input.inviteUrl,
        sentAt: new Date(),
      });

      if (this.nodeEnv === 'development') {
        this.logger.warn(
          [
            `[DEV MAIL PREVIEW]`,
            `To: ${input.to}`,
            `Subject: ${subject}`,
            `Verification Link: ${input.inviteUrl}`,
          ].join('\n  '),
        );
      }

      return { delivery: 'dev_log' };
    }

    try {
      const info = await this.getTransporter().sendMail({
        from: cfg.from,
        to: input.to,
        subject,
        text,
        html,
      });

      this.logger.log(
        { kind: 'workspace_invitation', messageId: info.messageId },
        'Sent verification email',
      );
      return { delivery: 'email', messageId: info.messageId };
    } catch (error) {
      this.logger.error(
        {
          kind: 'workspace_invitation',
          err: error instanceof Error ? error.name : 'unknown',
        },
        'Failed to deliver email via SMTP',
      );
      throw apiError(
        HttpStatus.BAD_GATEWAY,
        'mail_delivery_failed',
        'Could not deliver the verification email right now. Please try again.',
      );
    }
  }
}
