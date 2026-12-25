/**
 * Shared error vocabulary for the mail plugin.
 *
 * Every failure the plugin reports travels as a `MailError` with a stable
 * `code`, so callers (tools, the panel, tests) can branch on the code instead
 * of matching message text. `reason` is always safe to show: anything that
 * looks like a credential is redacted before it reaches this class.
 */

export const CODES = Object.freeze({
  INVALID_ARGUMENT: 'MAIL_INVALID_ARGUMENT',
  NOT_CONNECTED: 'MAIL_NOT_CONNECTED',
  CONNECT_FAILED: 'MAIL_CONNECT_FAILED',
  TLS_FAILED: 'MAIL_TLS_FAILED',
  AUTH_FAILED: 'MAIL_AUTH_FAILED',
  COMMAND_FAILED: 'MAIL_COMMAND_FAILED',
  FOLDER_NOT_FOUND: 'MAIL_FOLDER_NOT_FOUND',
  MESSAGE_NOT_FOUND: 'MAIL_MESSAGE_NOT_FOUND',
  TIMEOUT: 'MAIL_TIMEOUT',
  NOT_CONFIGURED: 'MAIL_NOT_CONFIGURED',
  DECODE_FAILED: 'MAIL_DECODE_FAILED',
});

const KNOWN = new Set(Object.values(CODES));

export class MailError extends Error {
  /**
   * @param {string} code one of CODES
   * @param {string} [reason] short, already-redacted explanation
   * @param {{ cause?: unknown }} [options]
   */
  constructor(code, reason = '', options = {}) {
    const known = KNOWN.has(code) ? code : CODES.COMMAND_FAILED;
    super(reason ? `${known}: ${reason}` : known, options.cause ? { cause: options.cause } : undefined);
    this.name = 'MailError';
    this.code = known;
    this.reason = reason;
  }

  toJSON() {
    return { ok: false, code: this.code, reason: this.reason };
  }
}

/** Build a `MailError` tersely inside `throw fail(...)` / `return fail(...)` call sites. */
export function fail(code, reason, options) {
  return new MailError(code, reason, options);
}

/**
 * Strip anything credential-shaped from a server string before it is stored in
 * an error reason or logged.
 *
 * IMAP servers echo back the command they rejected in some `NO`/`BAD`
 * responses, which can include the literal password from a failed LOGIN. The
 * patterns below cover the forms we have actually seen plus the generic
 * `LOGIN "user" "secret"` shape.
 */
export function redact(text) {
  if (typeof text !== 'string' || text.length === 0) return '';

  return text
    // LOGIN "user" "secret" / LOGIN user secret
    .replace(/\b(LOGIN)\s+("[^"]*"|\S+)(\s+)("[^"]*"|\S+)/gi, '$1 $2 ***')
    // AUTHENTICATE <mech> <blob>
    .replace(/\b(AUTHENTICATE)\s+(\S+)(\s+\S+)?/gi, (full, verb, mechanism) => `${verb} ${mechanism} ***`)
    // key=value pairs that name a credential
    .replace(/\b(pass(word)?|pwd|secret|token|authorization)\s*[=:]\s*("[^"]*"|\S+)/gi, '$1=***')
    // bearer-style headers
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._-]+/g, '$1 ***');
}

/** Wrap any thrown value as a `MailError`, preserving an existing code. */
export function asMailError(error, fallbackCode = CODES.COMMAND_FAILED, fallbackReason = '') {
  if (error instanceof MailError) return error;
  const reason = error instanceof Error ? error.message : String(error ?? '');
  return new MailError(fallbackCode, redact(reason) || fallbackReason, { cause: error });
}
