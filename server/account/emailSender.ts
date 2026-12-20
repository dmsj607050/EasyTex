/**
 * Email delivery for EasyTex account verification codes.
 *
 * Supports:
 * - QQ / 163 / corporate SMTP via nodemailer (recommended: existing lab mailbox + SMTP authorization code),
 * - a local outbox JSONL sender for automated tests / QA (EASYTEX_ACCOUNT_EMAIL_OUTBOX),
 * - explicit "unconfigured" state (verification-code endpoints return email-not-configured).
 *
 * SMTP secrets come from environment variables or a 0600 JSON file on the server and
 * are never logged, returned to clients, or written into the account database.
 */
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailSender {
  configured: boolean;
  /** Human-readable description that is safe to log (never includes the password). */
  description: string;
  send: (message: EmailMessage) => Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  replyTo?: string;
}

export function maskEmail(email: string): string {
  const [local, domain] = String(email || '').split('@');
  if (!local || !domain) return '<invalid-email>';
  if (local.length <= 2) return local[0] + '***@' + domain;
  return local.slice(0, 2) + '***@' + domain;
}

function envBool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

/** Build SMTP config from env. Returns null when required fields are missing. */
export function emailConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmtpConfig | null {
  const user = String(env.EASYTEX_ACCOUNT_SMTP_USER || '').trim();
  const pass = String(env.EASYTEX_ACCOUNT_SMTP_PASS || '').trim();
  if (!user || !pass) return null;
  const host = String(env.EASYTEX_ACCOUNT_SMTP_HOST || 'smtp.qq.com').trim();
  const port = Number(env.EASYTEX_ACCOUNT_SMTP_PORT || 465);
  const secure = envBool(env.EASYTEX_ACCOUNT_SMTP_SECURE, port === 465);
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const from = String(env.EASYTEX_ACCOUNT_SMTP_FROM || 'EasyTex <' + user + '>').trim();
  return { host, port, secure, user, pass, from, ...(env.EASYTEX_ACCOUNT_SMTP_REPLY_TO ? { replyTo: String(env.EASYTEX_ACCOUNT_SMTP_REPLY_TO).trim() } : {}) };
}

export function emailConfigFromFile(file: string): SmtpConfig | null {
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SmtpConfig>;
    const user = String(raw.user || '').trim();
    const pass = String(raw.pass || '').trim();
    const host = String(raw.host || 'smtp.qq.com').trim();
    const port = Number(raw.port || 465);
    if (!user || !pass || !host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
    const secure = raw.secure === undefined ? port === 465 : raw.secure === true;
    const from = String(raw.from || 'EasyTex <' + user + '>').trim();
    return { host, port, secure, user, pass, from, ...(raw.replyTo ? { replyTo: String(raw.replyTo).trim() } : {}) };
  } catch {
    return null;
  }
}

function createSmtpSender(config: SmtpConfig): EmailSender {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    pool: false,
  } as Parameters<typeof nodemailer.createTransport>[0]);
  return {
    configured: true,
    description: 'smtp ' + config.host + ':' + config.port + ' (' + maskEmail(config.user) + ')',
    send: async (message) => {
      await transporter.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(config.replyTo ? { replyTo: config.replyTo } : {}),
      });
    },
  };
}

function createOutboxSender(file: string): EmailSender {
  const resolved = path.resolve(file);
  return {
    configured: true,
    description: 'outbox file ' + resolved,
    send: async (message) => {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.appendFileSync(resolved, JSON.stringify({ ...message, at: new Date().toISOString() }) + '\n', 'utf8');
    },
  };
}

export function createUnconfiguredSender(): EmailSender {
  return {
    configured: false,
    description: 'unconfigured',
    send: async () => {
      throw new Error('Email sender is not configured.');
    },
  };
}

export interface EmailSenderResolution {
  sender: EmailSender;
  source: 'outbox' | 'env' | 'file' | 'none';
}

/**
 * Resolve the active email sender. Priority: outbox (tests) > env SMTP > config file.
 * The default config file location is /var/www/eastex-account/email.config.json.
 */
export function resolveEmailSender(options: { outboxFile?: string; configFile?: string; env?: NodeJS.ProcessEnv } = {}): EmailSenderResolution {
  const env = options.env ?? process.env;
  const outbox = String(options.outboxFile || env.EASYTEX_ACCOUNT_EMAIL_OUTBOX || '').trim();
  if (outbox) return { sender: createOutboxSender(outbox), source: 'outbox' };
  const fromEnv = emailConfigFromEnv(env);
  if (fromEnv) return { sender: createSmtpSender(fromEnv), source: 'env' };
  const configFile = String(options.configFile || env.EASYTEX_ACCOUNT_EMAIL_CONFIG || '/var/www/eastex-account/email.config.json').trim();
  const fromFile = configFile ? emailConfigFromFile(configFile) : null;
  if (fromFile) return { sender: createSmtpSender(fromFile), source: 'file' };
  return { sender: createUnconfiguredSender(), source: 'none' };
}

/** Build a clear, friendly email for a verification code. */
export function buildVerificationEmail(purpose: 'register' | 'reset', code: string, ttlMinutes: number): { subject: string; text: string; html: string } {
  const action = purpose === 'register' ? '注册 EasyTex 账号' : '重置 EasyTex 账号密码';
  const subject = purpose === 'register' ? 'EasyTex 注册验证码' : 'EasyTex 找回密码验证码';
  const text = [
    '你好，',
    '',
    '你正在' + action + '。验证码：',
    '',
    '    ' + code,
    '',
    '验证码 ' + ttlMinutes + ' 分钟内有效，仅可使用一次。请勿转发给他人。',
    '如果这不是你本人的操作，请忽略本邮件，你的账号不会因此发生变化。',
    '',
    '— EasyTex 账号系统（自动发送，请勿直接回复）',
  ].join('\n');
  const html = [
    '<div style="font-family: -apple-system, Segoe UI, Microsoft YaHei, sans-serif; color: #1f2937; line-height: 1.65; max-width: 520px; margin: 0 auto; padding: 24px;">',
    '  <h2 style="margin: 0 0 12px; font-size: 20px;">EasyTex 邮箱验证码</h2>',
    '  <p>你正在' + action + '，请在 EasyTex 页面输入以下 6 位验证码：</p>',
    '  <div style="margin: 16px 0; padding: 14px 18px; background: #f3f4f6; border-radius: 10px; font-size: 30px; font-weight: 700; letter-spacing: 8px; text-align: center;">' + code + '</div>',
    '  <p>验证码 <strong>' + ttlMinutes + ' 分钟</strong>内有效，仅可使用一次。请勿转发给他人。</p>',
    '  <p style="color: #6b7280; font-size: 13px;">如果这不是你本人的操作，请忽略本邮件，你的账号不会因此发生变化。</p>',
    '  <p style="color: #9ca3af; font-size: 12px; margin-top: 24px;">— EasyTex 账号系统（自动发送，请勿直接回复）</p>',
    '</div>',
  ].join('\n');
  return { subject, text, html };
}
