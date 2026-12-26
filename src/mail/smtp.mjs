/**
 * SMTP sending for the mailbox plugin.
 *
 * Wraps nodemailer (the same mature-library choice as imapflow/mailparser for
 * reading) and maps its failures onto the plugin's stable `MAIL_*` codes.
 * Credentials live in the same account record as IMAP: the authorization code
 * works for both.
 */

import nodemailer from 'nodemailer';
import { CODES, fail, redact } from './errors.mjs';

export const DEFAULT_SMTP_PORT = 465;
export const DEFAULT_SMTP_STARTTLS_PORT = 587;

/**
 * Derive the SMTP host from the mail address (`smtp.<domain>`), mirroring the
 * IMAP side's `imap.<domain>` rule. Never hard-coded: a different mailbox gets
 * a different server for free.
 */
export function smtpHostFor(address) {
  const value = String(address ?? '');
  const at = value.lastIndexOf('@');
  if (at < 0) return '';
  const domain = value.slice(at + 1).trim().toLowerCase();
  return domain ? `smtp.${domain}` : '';
}

export function createSmtpSender({
  host,
  port = DEFAULT_SMTP_PORT,
  secure = true,
  user,
  password,
  connectTimeoutMs = 20_000,
  commandTimeoutMs = 90_000,
} = {}) {
  let transport = null;

  function build() {
    if (transport !== null) return transport;
    transport = nodemailer.createTransport({
      host,
      port,
      secure: secure !== false,
      auth: { user, pass: password },
      tls: { rejectUnauthorized: false },
      connectionTimeout: connectTimeoutMs,
      greetingTimeout: connectTimeoutMs,
      socketTimeout: commandTimeoutMs,
    });
    return transport;
  }

  function mapError(error) {
    const code = String(error?.code ?? '');
    const text = redact(String(error?.message ?? error));
    if (/EAUTH|Invalid login|authentication/i.test(`${code} ${text}`)) return fail(CODES.AUTH_FAILED, text);
    if (/ETIMEDOUT|ESOCKET/i.test(code)) return fail(CODES.TIMEOUT, text);
    if (/ECONNECTION|ENOTFOUND|ECONNREFUSED/i.test(code)) return fail(CODES.CONNECT_FAILED, text);
    if (/ETLS|certificate|self.signed/i.test(`${code} ${text}`)) return fail(CODES.TLS_FAILED, text);
    return fail(CODES.COMMAND_FAILED, text);
  }

  return {
    /**
     * @param {{to: string[], cc?: string[], bcc?: string[], subject?: string, text?: string, html?: string}} message
     * @returns {Promise<{messageId: string, accepted: string[], rejected: string[], response: string}>}
     */
    async send(message) {
      const t = build();
      try {
        const info = await t.sendMail({ from: user, ...message });
        return {
          messageId: typeof info.messageId === 'string' ? info.messageId : '',
          accepted: Array.isArray(info.accepted) ? info.accepted.map(String) : [],
          rejected: Array.isArray(info.rejected) ? info.rejected.map(String) : [],
          response: redact(String(info.response ?? '')),
        };
      } catch (error) {
        throw mapError(error);
      }
    },

    close() {
      const t = transport;
      transport = null;
      try { t?.close?.(); } catch { /* closing is best-effort */ }
    },
  };
}

/** Collect the addresses nodemailer reports a failure on, so a caller can tell which one was rejected. */
export function rejectedAddresses(info) {
  return Array.isArray(info?.rejected) ? info.rejected.map(String) : [];
}
