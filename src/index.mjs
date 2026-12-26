/**
 * Host half of the Cloud Space mailbox plugin (`@tigaly/dsh-ecpan-mail`).
 *
 * The IMAP transport lives in `./mail/mailbox.mjs` and is owned by another
 * implementation; this file is the shell described by `docs/CONTRACT.md` §5–§6:
 *
 * - the mailbox account (address, authorization code, server, port, TLS) is
 *   persisted through the injected `store` (the plugin wires it to DSH's
 *   `storageDomain`), and **every** outward view of it is masked;
 * - at most one IMAP connection exists at a time, commands run one after
 *   another, and an injected timer disconnects after 60 s of idleness;
 * - the five contract tools are registered and never throw into the agent:
 *   every failure becomes `{ ok: false, code, reason }`;
 * - `ctx.ecpanMail` exposes the same service to the panel.
 *
 * Both the mailbox factory and the store are injected, and `./mail/mailbox.mjs`
 * is only imported inside `connect()`. A branch (or test) without that module
 * therefore still loads this plugin; only connecting fails, and it fails with a
 * `MailError` instead of a module-resolution crash at import time.
 */

import { CODES, MailError, asMailError, fail, redact } from './mail/errors.mjs';
import { DEFAULT_SMTP_PORT, DEFAULT_SMTP_STARTTLS_PORT, createSmtpSender, smtpHostFor } from './mail/smtp.mjs';

export const name = 'ecpan-mail';

/** Tools, storage and the panel are all optional services; nothing is a hard dependency. */
export const inject = [];

export const DEFAULT_FOLDER = 'INBOX';
export const DEFAULT_IMPLICIT_TLS_PORT = 993;
export const DEFAULT_STARTTLS_PORT = 143;
export const DEFAULT_PORT = DEFAULT_IMPLICIT_TLS_PORT;
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
/**
 * Upper bound of one rendered tool result. A single message can reach tens of
 * megabytes, and the rendered content is what enters the model's context, so
 * the text is cut with an explicit marker rather than silently flooding it. The
 * returned value itself is untouched: callers still get the parsed message.
 */
export const MAIL_MAX_RENDER_CHARS = 256 * 1024;
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
/**
 * Timeout for one IMAP command issued through the tools.
 *
 * A real mailbox measured on this plugin's target server returned a 15.9 MiB
 * message in ~17s (bandwidth plus attachment decoding), so `mailbox.mjs`'s own
 * 30s default leaves too little headroom: a slightly larger message would fail
 * mid-download as MAIL_TIMEOUT instead of returning a truncated result. 90s
 * keeps roughly five times the observed worst case while still bounding a hung
 * server.
 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 90_000;
/** Connecting is a handshake, not a transfer; it does not need the command budget. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
/** What the authorization code looks like once it has been saved. */
export const MASKED_PASSWORD = '****';

export const MAIL_DOMAIN_NAME = 'ecpan_mail';
export const MAIL_RECORD_VERSION = 1;
const ACCOUNT_KEY = 'account';

/** Wire namespace of the panel Remote and the methods it carries. */
export const MAIL_REMOTE_NAMESPACE = 'ecpanMail';
export const MAIL_REMOTE_METHODS = Object.freeze(['get', 'save', 'clear', 'status', 'probe']);
/** Cordis service key of the Remote controller; `ecpanMail` stays the plain service. */
export const MAIL_REMOTE_SERVICE_KEY = 'ecpanMailRemote';

export const MAIL_TOOL_NAMES = Object.freeze([
  'mail_list_folders',
  'mail_list_messages',
  'mail_read_message',
  'mail_search',
  'mail_mark_read',
  'mail_send',
]);

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/* ------------------------------------------------------------------ errors */

function invalidArgument(reason) {
  return fail(CODES.INVALID_ARGUMENT, reason);
}

function errorText(error) {
  if (error instanceof Error) return error.message;
  return String(error ?? '');
}

/* --------------------------------------------------------------- masking */

/**
 * Mask a mail address for display: `zhangsan@example.com` becomes
 * `zh***@example.com`. The domain is kept because it is what the user
 * has to recognize; the local part is not.
 *
 * @param {unknown} value - stored address.
 * @returns {string} masked address, or an empty string when there is none.
 */
export function maskMailAddress(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const at = text.lastIndexOf('@');
  if (at <= 0) return text === '' ? '' : '***';
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  const keep = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
  return `${keep}***@${domain}`;
}

/**
 * The only shape in which a mailbox account may leave the plugin. The password
 * is a constant, not a transformation, so there is nothing to reverse.
 *
 * @param {object|null|undefined} account - full stored record, if any.
 * @returns {object} public configuration.
 */
export function publicMailConfig(account) {
  if (account === null || account === undefined) {
    return Object.freeze({
      configured: false,
      email: '',
      password: '',
      host: '',
      port: DEFAULT_PORT,
      secure: true,
      smtpHost: '',
      smtpPort: DEFAULT_SMTP_PORT,
      smtpSecure: true,
    });
  }
  return Object.freeze({
    configured: true,
    email: maskMailAddress(account.email),
    password: MASKED_PASSWORD,
    host: account.host,
    port: account.port,
    secure: account.secure === true,
    smtpHost: typeof account.smtpHost === 'string' ? account.smtpHost : '',
    smtpPort: Number.isInteger(account.smtpPort) ? account.smtpPort : DEFAULT_SMTP_PORT,
    smtpSecure: account.smtpSecure !== false,
  });
}

/* ------------------------------------------------------------ validation */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asObject(value, label) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) throw invalidArgument(`${label} must be an object`);
  return value;
}

function validateKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidArgument(`${label} does not accept the field "${key}"`);
  }
}

function readBoolean(value, label) {
  if (typeof value !== 'boolean') throw invalidArgument(`${label} must be a boolean`);
  return value;
}

function readMailAddress(value) {
  if (typeof value !== 'string') throw invalidArgument('email must be a string');
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(trimmed)) {
    throw invalidArgument('email must be a valid mail address');
  }
  if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw invalidArgument('email must not contain control characters');
  return trimmed;
}

function readPassword(value) {
  if (typeof value !== 'string') throw invalidArgument('password must be a string');
  if (value.trim().length === 0) throw invalidArgument('password must not be empty');
  if (value.length > 512) throw invalidArgument('password is longer than 512 characters');
  return value;
}

function readHost(value) {
  if (typeof value !== 'string') throw invalidArgument('host must be a string');
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 253) throw invalidArgument('host must be a DNS name or an IP address');
  if (/\s|@|\//u.test(trimmed) || trimmed.includes('..') || trimmed.startsWith('.') || trimmed.endsWith('.')) {
    throw invalidArgument('host must be a DNS name or an IP address without a scheme');
  }
  if (!/^[a-z0-9.-]+$/u.test(trimmed)) throw invalidArgument('host must be a DNS name or an IP address');
  return trimmed;
}

function readPort(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw invalidArgument('port must be an integer between 1 and 65535');
  }
  return value;
}

function hostForAddress(email) {
  return `imap.${email.slice(email.lastIndexOf('@') + 1)}`;
}

/**
 * Validate a configuration patch and merge it with what is already stored.
 *
 * A missing `password` means "keep the saved authorization code", which is what
 * the panel sends: the form never receives the real code, only `****`. The very
 * first save therefore has to carry both the address and the code.
 *
 * @param {object} input - panel/tool supplied patch.
 * @param {object|null} previous - current record, if any.
 * @returns {object} the complete record (without `updatedAt`).
 */
export function normalizeMailConfigInput(input, previous = null) {
  const patch = asObject(input, 'config');
  validateKeys(patch, ['email', 'password', 'host', 'port', 'secure', 'smtpHost', 'smtpPort', 'smtpSecure'], 'config');

  const email = patch.email === undefined
    ? previous?.email
    : readMailAddress(patch.email);
  const password = patch.password === undefined
    ? previous?.password
    : readPassword(patch.password);
  if (email === undefined || email === null) {
    throw invalidArgument('email is required the first time the mailbox is configured');
  }
  if (password === undefined || password === null) {
    throw invalidArgument('password is required the first time the mailbox is configured');
  }

  const secure = patch.secure === undefined
    ? (previous?.secure ?? true)
    : readBoolean(patch.secure, 'secure');
  const sameAddress = previous !== null && previous !== undefined && previous.email === email;

  let host;
  if (patch.host !== undefined) host = readHost(patch.host);
  else if (sameAddress) host = previous.host;
  else host = hostForAddress(email);

  let port;
  if (patch.port !== undefined) port = readPort(patch.port);
  else if (sameAddress && (previous?.secure ?? true) === secure) port = previous.port;
  else port = secure ? DEFAULT_IMPLICIT_TLS_PORT : DEFAULT_STARTTLS_PORT;

  // SMTP is configured alongside IMAP and mirrors it: an explicit server wins,
  // otherwise the same address keeps its previous value or derives smtp.<domain>.
  const smtpSecure = patch.smtpSecure === undefined
    ? (previous?.smtpSecure ?? true)
    : readBoolean(patch.smtpSecure, 'smtpSecure');
  let smtpHost;
  if (patch.smtpHost !== undefined) smtpHost = readHost(patch.smtpHost);
  else if (sameAddress) smtpHost = previous.smtpHost || smtpHostFor(email);
  else smtpHost = smtpHostFor(email);
  let smtpPort;
  if (patch.smtpPort !== undefined) smtpPort = readPort(patch.smtpPort);
  else if (sameAddress && (previous?.smtpSecure ?? true) === smtpSecure) smtpPort = previous.smtpPort;
  else smtpPort = smtpSecure ? DEFAULT_SMTP_PORT : DEFAULT_SMTP_STARTTLS_PORT;

  return {
    version: MAIL_RECORD_VERSION,
    email,
    password,
    host,
    port,
    secure,
    smtpHost,
    smtpPort,
    smtpSecure,
  };
}

function recordField(read, value, label) {
  try {
    return read(value);
  } catch (error) {
    throw new TypeError(`ecpan-mail: the stored mailbox record has an invalid ${label}: ${errorText(error)}`);
  }
}

/** Parse one stored record; a damaged record must never silently become "unconfigured success". */
export function parseMailAccountRecord(value) {
  if (!isPlainObject(value)) throw new TypeError('ecpan-mail: the stored mailbox record must be an object');
  if (value.version !== MAIL_RECORD_VERSION) {
    throw new TypeError(`ecpan-mail: unsupported mailbox record version ${String(value.version)}`);
  }
  const record = {
    version: MAIL_RECORD_VERSION,
    email: recordField(readMailAddress, value.email, 'email'),
    password: recordField(readPassword, value.password, 'password'),
    host: recordField(readHost, value.host, 'host'),
    port: recordField(readPort, value.port, 'port'),
    secure: recordField(readBoolean, value.secure, 'secure'),
    // Older records (before SMTP became configurable) carry no smtp* fields:
    // derive the host and use the implicit-TLS default so they keep working.
    smtpHost: value.smtpHost === undefined || value.smtpHost === '' ? '' : recordField(readHost, value.smtpHost, 'smtpHost'),
    smtpPort: value.smtpPort === undefined ? DEFAULT_SMTP_PORT : recordField(readPort, value.smtpPort, 'smtpPort'),
    smtpSecure: value.smtpSecure === undefined ? true : recordField(readBoolean, value.smtpSecure, 'smtpSecure'),
    updatedAt: typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt))
      ? value.updatedAt
      : null,
  };
  return record;
}

const ACCOUNT_RECORD_SCHEMA = Object.freeze({
  parse: parseMailAccountRecord,
  safeParse(value) {
    try {
      return { success: true, data: parseMailAccountRecord(value) };
    } catch (error) {
      return { success: false, error };
    }
  },
});

/**
 * The storage domain declaration.
 *
 * Hand-rolled `parse`/`safeParse` instead of a Zod import: this package ships no
 * runtime dependencies beyond the mail stack, and the domain facility only
 * needs the schema facet (`defineDomain`'s type is structural). The same shape
 * is used by sibling plugins.
 */
export const MAIL_ACCOUNT_DOMAIN = Object.freeze({
  name: MAIL_DOMAIN_NAME,
  version: 1,
  layout: 'per-record',
  tables: Object.freeze({
    account: Object.freeze({ valueSchema: ACCOUNT_RECORD_SCHEMA }),
  }),
});

/* ---------------------------------------------------------------- storage */

/**
 * Account store over an optional `storageDomain`.
 *
 * Without the domain (or when it refuses to open, for example because another
 * consumer already holds that name) the store degrades to memory and says so;
 * losing configuration is better than a plugin that refuses to load.
 *
 * @param {{ storageDomain?: object, logger?: object }} options - storage facility and diagnostics.
 */
export function createMailAccountStore({ storageDomain, logger } = {}) {
  // The storage domain may start after this row does (policy's attach-on-arrival
  // pattern), so the domain is mutable and `attach()` resets the opened handle.
  let domain = storageDomain;
  let opened = null;
  let table = null;
  let memory = null;

  async function openTable() {
    if (table !== null) return table;
    if (domain === null || domain === undefined || typeof domain.open !== 'function') return null;
    opened = await domain.open(MAIL_ACCOUNT_DOMAIN);
    table = opened.table('account');
    return table;
  }

  async function kv() {
    try {
      return await openTable();
    } catch (error) {
      logger?.warn?.('[ecpan-mail] the mailbox storage domain is unavailable; configuration stays in memory', errorText(error));
      return null;
    }
  }

  return {
    get backend() {
      return table === null ? 'memory' : 'storage';
    },

    /**
     * Adopt a storage domain that arrived later than this store.
     *
     * A row can load before `storageDomain` starts; the panel would then read
     * "memory only" forever. Resetting the handle makes the next read open the
     * real table instead.
     */
    attach(next) {
      if (next === null || next === undefined || typeof next.open !== 'function') return;
      domain = next;
      opened = null;
      table = null;
    },

    async load() {
      const store = await kv();
      if (store === null) return memory;
      const row = store.get(ACCOUNT_KEY);
      if (row === undefined) return null;
      try {
        return parseMailAccountRecord(row);
      } catch (error) {
        logger?.warn?.('[ecpan-mail] the stored mailbox record is damaged; the mailbox reads as unconfigured', errorText(error));
        return null;
      }
    },

    async save(record) {
      const validated = parseMailAccountRecord({ ...record, updatedAt: new Date().toISOString() });
      const store = await kv();
      memory = validated;
      if (store === null) return;
      await store.put(ACCOUNT_KEY, validated);
    },

    async clear() {
      memory = null;
      const store = await kv();
      if (store === null) return;
      await store.delete(ACCOUNT_KEY);
    },

    async close() {
      const handle = opened;
      opened = null;
      table = null;
      try {
        await handle?.close?.();
      } catch (error) {
        logger?.warn?.('[ecpan-mail] closing the mailbox storage domain failed', errorText(error));
      }
    },
  };
}

/* ---------------------------------------------------------------- service */

function optionalFolder(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidArgument('folder must be a string');
  const trimmed = value.trim();
  if (trimmed.length === 0) throw invalidArgument('folder must not be empty');
  if (trimmed.length > 512 || /[\u0000\r\n]/u.test(trimmed)) throw invalidArgument('folder contains unsupported characters');
  return trimmed;
}

function optionalOffset(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalidArgument('offset must be a non-negative integer');
  }
  return value;
}

function optionalLimit(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalidArgument('limit must be a positive integer');
  }
  // The contract caps a page at 100 entries; asking for more is clamped rather
  // than rejected, because the caller (usually the model) means "as many as you
  // can give me".
  return Math.min(value, MAX_LIMIT);
}

function optionalBoolean(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw invalidArgument(`${label} must be a boolean`);
  return value;
}

function optionalIsoDate(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidArgument(`${label} must be an ISO date string`);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw invalidArgument(`${label} must be an ISO date string`);
  return new Date(timestamp).toISOString();
}

function optionalUid(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw invalidArgument('uid must be a positive integer');
  }
  return value;
}

function normalizeListMessagesArgs(input) {
  const args = asObject(input, 'mail_list_messages');
  validateKeys(args, ['folder', 'offset', 'limit', 'unreadOnly', 'since', 'before'], 'mail_list_messages');
  return {
    folder: optionalFolder(args.folder),
    offset: optionalOffset(args.offset),
    limit: optionalLimit(args.limit),
    unreadOnly: optionalBoolean(args.unreadOnly, 'unreadOnly'),
    since: optionalIsoDate(args.since, 'since'),
    before: optionalIsoDate(args.before, 'before'),
  };
}

function normalizeReadMessageArgs(input) {
  const args = asObject(input, 'mail_read_message');
  validateKeys(args, ['uid', 'folder', 'markSeen'], 'mail_read_message');
  return {
    uid: optionalUid(args.uid),
    folder: optionalFolder(args.folder),
    markSeen: optionalBoolean(args.markSeen, 'markSeen'),
  };
}

function normalizeSearchArgs(input) {
  const args = asObject(input, 'mail_search');
  validateKeys(args, ['folder', 'unseenOnly', 'subject', 'from', 'since', 'before', 'limit'], 'mail_search');
  const normalized = {
    folder: optionalFolder(args.folder),
    unseenOnly: optionalBoolean(args.unseenOnly, 'unseenOnly'),
    subject: optionalText(args.subject, 'subject'),
    from: optionalText(args.from, 'from'),
    since: optionalIsoDate(args.since, 'since'),
    before: optionalIsoDate(args.before, 'before'),
    limit: optionalLimit(args.limit),
  };
  const hasCondition = normalized.unseenOnly === true
    || normalized.subject !== undefined
    || normalized.from !== undefined
    || normalized.since !== undefined
    || normalized.before !== undefined;
  if (!hasCondition) throw invalidArgument('mail_search needs at least one of unseenOnly, subject, from, since or before');
  return normalized;
}

function normalizeMarkReadArgs(input) {
  const args = asObject(input, 'mail_mark_read');
  validateKeys(args, ['uid', 'folder', 'seen'], 'mail_mark_read');
  return {
    uid: optionalUid(args.uid),
    folder: optionalFolder(args.folder),
    seen: optionalBoolean(args.seen, 'seen'),
  };
}

function optionalText(value, label) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidArgument(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw invalidArgument(`${label} must not be empty`);
  if (trimmed.length > 512 || /[\u0000\r\n]/u.test(trimmed)) throw invalidArgument(`${label} contains unsupported characters`);
  return trimmed;
}

/** A mail body: unlike a header line it may contain newlines and be long. */
function boundedBody(value, label, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidArgument(`${label} must be a string`);
  if (value.length === 0) throw invalidArgument(`${label} must not be empty`);
  if (value.length > max) throw invalidArgument(`${label} must be at most ${max} characters`);
  return value;
}

function normalizeRecipients(value, label, required) {
  if (value === undefined || value === null) {
    if (required) throw invalidArgument(`${label} is required`);
    return undefined;
  }
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0) throw invalidArgument(`${label} must not be empty`);
  if (list.length > 50) throw invalidArgument(`${label} accepts at most 50 addresses`);
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw invalidArgument(`${label} entries must be strings`);
    const trimmed = item.trim();
    if (/[\u0000-\u001f\u007f]/u.test(trimmed)) throw invalidArgument(`${label} contains control characters`);
    if (trimmed.length === 0 || trimmed.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(trimmed)) {
      throw invalidArgument(`${label} contains an invalid address`);
    }
    out.push(trimmed);
  }
  return out;
}

function normalizeSendArgs(input) {
  const args = asObject(input, 'mail_send');
  validateKeys(args, ['to', 'cc', 'bcc', 'subject', 'text', 'html'], 'mail_send');
  const to = normalizeRecipients(args.to, 'to', true);
  const cc = normalizeRecipients(args.cc, 'cc', false);
  const bcc = normalizeRecipients(args.bcc, 'bcc', false);
  const subject = optionalText(args.subject, 'subject') ?? '';
  const text = boundedBody(args.text, 'text', 4_000_000);
  const html = boundedBody(args.html, 'html', 4_000_000);
  if (text === undefined && html === undefined) throw invalidArgument('mail_send needs text or html');
  return { to, cc, bcc, subject, text, html };
}

/**
 * The mailbox shell.
 *
 * @param {object} options
 * @param {(options: object) => Promise<object>} options.mailboxFactory - builds the contract §2 client.
 * @param {object} options.store - `{ load, save, clear, close? }`, injected so tests can be synchronous-truthful.
 * @param {object} [options.logger] - diagnostics; never receives credentials.
 * @param {(callback: () => void, delay: number) => unknown} [options.setTimer] - timer injection.
 * @param {(handle: unknown) => void} [options.clearTimer] - timer injection.
 * @param {number} [options.idleTimeoutMs] - idleness before the connection closes.
 */
export function createMailService(options = {}) {
  const {
    mailboxFactory,
    smtpSenderFactory = createSmtpSender,
    store,
    logger,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (handle) => clearTimeout(handle),
    idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  } = options;

  if (typeof mailboxFactory !== 'function') throw new TypeError('createMailService requires a mailboxFactory function');
  if (store === null || store === undefined || typeof store.load !== 'function' || typeof store.save !== 'function') {
    throw new TypeError('createMailService requires a store with load() and save()');
  }

  /** @type {object|null} */
  let account;
  let loading = null;
  /** @type {{ key: string, instance: object }|null} */
  let connection = null;
  let queue = Promise.resolve();
  let idleTimer = null;
  let pendingClose = Promise.resolve();
  let closed = false;

  async function loadAccount() {
    if (account !== undefined) return account;
    if (loading === null) {
      loading = Promise.resolve()
        .then(() => store.load())
        .then((value) => {
          account = value ?? null;
          return account;
        })
        .finally(() => {
          loading = null;
        });
    }
    return loading;
  }

  async function requireAccount() {
    const current = await loadAccount();
    if (current === null) throw fail(CODES.NOT_CONFIGURED, 'no mailbox account is configured');
    return current;
  }

  function clearIdleTimer() {
    if (idleTimer === null) return;
    try {
      clearTimer(idleTimer);
    } catch (error) {
      logger?.warn?.('[ecpan-mail] clearing the idle timer failed', errorText(error));
    }
    idleTimer = null;
  }

  async function disconnect() {
    clearIdleTimer();
    const current = connection;
    connection = null;
    if (current === null) return;
    try {
      await current.instance.close?.();
    } catch (error) {
      logger?.warn?.('[ecpan-mail] closing the IMAP connection failed', redact(errorText(error)));
    }
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (!(idleTimeoutMs > 0)) return;
    const handle = setTimer(() => {
      idleTimer = null;
      pendingClose = pendingClose
        .then(() => disconnect())
        .catch((error) => logger?.warn?.('[ecpan-mail] the idle disconnect failed', errorText(error)));
    }, idleTimeoutMs);
    idleTimer = handle;
    if (handle !== null && typeof handle === 'object' && typeof handle.unref === 'function') handle.unref();
  }

  function connectionKey(current) {
    return [current.email, current.host, current.port, current.secure === true ? '1' : '0', current.password].join('\u0000');
  }

  async function connect(current) {
    // A close triggered by the idle timer may still be in flight; connecting on
    // top of it would leave two sockets.
    await pendingClose;
    const key = connectionKey(current);
    if (connection !== null && connection.key === key) return connection.instance;
    if (connection !== null) await disconnect();
    const instance = await mailboxFactory({
      host: current.host,
      port: current.port,
      secure: current.secure === true,
      user: current.email,
      password: current.password,
      connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      commandTimeoutMs: DEFAULT_COMMAND_TIMEOUT_MS,
      logger,
    });
    if (instance === null || instance === undefined || typeof instance.connect !== 'function') {
      throw fail(CODES.CONNECT_FAILED, 'the mailbox factory returned no IMAP client');
    }
    try {
      await instance.connect();
    } catch (error) {
      try {
        await instance.close?.();
      } catch {
        // The connect failure is the one worth reporting.
      }
      throw asMailError(error, CODES.CONNECT_FAILED, 'the IMAP connection failed');
    }
    connection = { key, instance };
    return instance;
  }

  /**
   * Serialize one command: at most one mailbox call runs at a time, and a
   * failed predecessor never blocks the queue.
   */
  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * One serialized command.
   *
   * `prepare` runs after the configuration check and *before* connecting, so an
   * invalid argument never opens a connection or touches the mailbox.
   */
  function run(prepare, operation) {
    return enqueue(async () => {
      if (closed) throw fail(CODES.COMMAND_FAILED, 'the mail service is closed');
      // A timer armed after the previous command must not fire in the middle of
      // this one and close the connection under it.
      clearIdleTimer();
      const current = await requireAccount();
      const prepared = prepare();
      const mailbox = await connect(current);
      try {
        return await operation(mailbox, prepared);
      } finally {
        armIdleTimer();
      }
    });
  }

  async function openFolder(mailbox, folder, readOnly) {
    try {
      return await mailbox.openFolder(folder, { readOnly });
    } catch (error) {
      throw asMailError(error, CODES.FOLDER_NOT_FOUND, `folder ${folder} could not be opened`);
    }
  }

  async function getConfig() {
    return publicMailConfig(await loadAccount());
  }

  async function saveConfig(input) {
    const patch = asObject(input, 'config');
    const previous = await loadAccount();
    const record = {
      ...normalizeMailConfigInput(patch, previous),
      updatedAt: new Date().toISOString(),
    };
    try {
      await store.save(record);
    } catch (error) {
      throw fail(CODES.COMMAND_FAILED, `the mailbox configuration could not be saved: ${redact(errorText(error))}`);
    }
    account = record;
    pendingClose = pendingClose.then(() => disconnect());
    await pendingClose;
    return publicMailConfig(record);
  }

  async function clearConfig() {
    account = null;
    try {
      await store.clear?.();
    } catch (error) {
      throw fail(CODES.COMMAND_FAILED, `the mailbox configuration could not be cleared: ${redact(errorText(error))}`);
    }
    pendingClose = pendingClose.then(() => disconnect());
    await pendingClose;
    return publicMailConfig(null);
  }

  async function status() {
    const current = await loadAccount();
    return {
      configured: current !== null,
      account: publicMailConfig(current),
      connection: connection === null ? 'idle' : 'connected',
      backend: typeof store.backend === 'string' ? store.backend : 'unknown',
    };
  }

  async function probe() {
    return run(() => undefined, async (mailbox) => {
      const folders = await mailbox.listFolders();
      return { ok: true, folders: Array.isArray(folders) ? folders.length : 0 };
    });
  }

  async function listFolders() {
    return run(() => undefined, async (mailbox) => {
      const folders = await mailbox.listFolders();
      return { folders: Array.isArray(folders) ? folders : [] };
    });
  }

  async function listMessages(input) {
    return run(
      () => normalizeListMessagesArgs(input),
      async (mailbox, args) => {
        const folder = args.folder ?? DEFAULT_FOLDER;
        await openFolder(mailbox, folder, true);
        const page = await mailbox.listMessages({
          offset: args.offset ?? 0,
          limit: args.limit ?? DEFAULT_LIMIT,
          unreadOnly: args.unreadOnly === true,
          ...(args.since === undefined ? {} : { since: args.since }),
          ...(args.before === undefined ? {} : { before: args.before }),
        });
        return {
          folder,
          total: typeof page?.total === 'number' ? page.total : 0,
          messages: Array.isArray(page?.messages) ? page.messages : [],
        };
      },
    );
  }

  async function readMessage(input) {
    return run(
      () => normalizeReadMessageArgs(input),
      async (mailbox, args) => {
        const folder = args.folder ?? DEFAULT_FOLDER;
        const markSeen = args.markSeen === true;
        // Read-only unless the caller asked to mark it seen: the mailbox client
        // then uses BODY.PEEK, which leaves \Seen alone.
        await openFolder(mailbox, folder, !markSeen);
        const message = await mailbox.fetchMessage(args.uid, { markSeen });
        return {
          message,
          attachments: Array.isArray(message?.attachments) ? message.attachments : [],
        };
      },
    );
  }

  async function search(input) {
    return run(
      () => normalizeSearchArgs(input),
      async (mailbox, args) => {
        const folder = args.folder ?? DEFAULT_FOLDER;
        await openFolder(mailbox, folder, true);
        const result = await mailbox.search({
          unseenOnly: args.unseenOnly === true,
          ...(args.subject === undefined ? {} : { subject: args.subject }),
          ...(args.from === undefined ? {} : { from: args.from }),
          ...(args.since === undefined ? {} : { since: args.since }),
          ...(args.before === undefined ? {} : { before: args.before }),
        });
        const uids = Array.isArray(result?.uids) ? [...result.uids] : [];
        return {
          folder,
          uids: args.limit === undefined ? uids : uids.slice(0, args.limit),
          total: uids.length,
        };
      },
    );
  }

  async function markRead(input) {
    return run(
      () => normalizeMarkReadArgs(input),
      async (mailbox, args) => {
        const folder = args.folder ?? DEFAULT_FOLDER;
        const seen = args.seen === undefined ? true : args.seen;
        await openFolder(mailbox, folder, false);
        await mailbox.setFlags(args.uid, {
          add: seen ? ['\\Seen'] : [],
          remove: seen ? [] : ['\\Seen'],
        });
        // The contract's `setFlags` returns nothing, so the flags reported back
        // are exactly the ones this call applied — never a guess about the rest.
        return { uid: args.uid, flags: seen ? ['\\Seen'] : [] };
      },
    );
  }

  async function sendMessage(input) {
    const args = normalizeSendArgs(input);
    const current = await loadAccount();
    if (current === null || current === undefined) {
      throw fail(CODES.NOT_CONFIGURED, 'no mailbox is configured');
    }
    // Prefer the configured SMTP server; fall back to smtp.<domain> for
    // records saved before SMTP had its own settings.
    const smtpHost = typeof current.smtpHost === 'string' && current.smtpHost !== ''
      ? current.smtpHost
      : smtpHostFor(current.email);
    if (smtpHost === '') {
      throw fail(CODES.NOT_CONFIGURED, 'the mailbox address has no domain to derive an SMTP server from');
    }
    // Same account record as IMAP: the authorization code covers SMTP too.
    // No IMAP connection is touched, so a send never disturbs the idle timer.
    const sender = smtpSenderFactory({
      host: smtpHost,
      port: Number.isInteger(current.smtpPort) ? current.smtpPort : DEFAULT_SMTP_PORT,
      secure: current.smtpSecure !== false,
      user: current.email,
      password: current.password,
      connectTimeoutMs: 20_000,
      commandTimeoutMs: DEFAULT_COMMAND_TIMEOUT_MS,
    });
    try {
      const result = await sender.send({
        to: args.to,
        ...(args.cc === undefined ? {} : { cc: args.cc }),
        ...(args.bcc === undefined ? {} : { bcc: args.bcc }),
        subject: args.subject,
        ...(args.text === undefined ? {} : { text: args.text }),
        ...(args.html === undefined ? {} : { html: args.html }),
      });
      return { from: current.email, to: args.to, subject: args.subject, ...result };
    } finally {
      sender.close();
    }
  }

  async function close() {
    if (closed) return;
    closed = true;
    clearIdleTimer();
    await pendingClose.catch(() => {});
    await disconnect();
  }

  return {
    getConfig,
    saveConfig,
    clearConfig,
    status,
    probe,
    listFolders,
    listMessages,
    readMessage,
    search,
    markRead,
    sendMessage,
    close,
    get connectionState() {
      return connection === null ? 'idle' : 'connected';
    },
    get idleTimeoutMs() {
      return idleTimeoutMs;
    },
  };
}

/* ------------------------------------------------------------------ tools */

function renderToolValue(value) {
  if (value !== null && typeof value === 'object' && value.ok === false) {
    return `${value.code}${value.reason ? `: ${value.reason}` : ''}`;
  }
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text.length > MAIL_MAX_RENDER_CHARS) {
    const omitted = text.length - MAIL_MAX_RENDER_CHARS;
    return `${text.slice(0, MAIL_MAX_RENDER_CHARS)}\n[ecpan-mail] rendered result truncated: ${omitted} characters omitted. Read one message, narrow the page, or lower the limit for the full content.`;
  }
  return text;
}

function failureOf(error) {
  const mailError = error instanceof MailError
    ? error
    : asMailError(error, CODES.COMMAND_FAILED, 'the mail operation failed');
  return { ok: false, code: mailError.code, reason: redact(mailError.reason ?? '') };
}

const LIST_MESSAGES_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    folder: { type: 'string', description: 'Folder path; defaults to INBOX.' },
    offset: { type: 'integer', description: 'Zero-based index of the first message, newest first.' },
    limit: { type: 'integer', description: 'Page size, 1 to 100; defaults to 20.' },
    unreadOnly: { type: 'boolean', description: 'Only messages that are not \\Seen.' },
    since: { type: 'string', description: 'Only messages on or after this ISO date.' },
    before: { type: 'string', description: 'Only messages before this ISO date.' },
  },
  additionalProperties: false,
});

const READ_MESSAGE_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    uid: { type: 'integer', description: 'IMAP UID of the message.' },
    folder: { type: 'string', description: 'Folder path; defaults to INBOX.' },
    markSeen: { type: 'boolean', description: 'Mark the message as read; defaults to false so reading changes nothing.' },
  },
  required: ['uid'],
  additionalProperties: false,
});

const SEARCH_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    folder: { type: 'string', description: 'Folder path; defaults to INBOX.' },
    unseenOnly: { type: 'boolean', description: 'Only unread messages.' },
    subject: { type: 'string', description: 'Subject contains this text.' },
    from: { type: 'string', description: 'From header contains this text.' },
    since: { type: 'string', description: 'Only messages on or after this ISO date.' },
    before: { type: 'string', description: 'Only messages before this ISO date.' },
    limit: { type: 'integer', description: 'Return at most this many UIDs.' },
  },
  additionalProperties: false,
});

const MARK_READ_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    uid: { type: 'integer', description: 'IMAP UID of the message.' },
    folder: { type: 'string', description: 'Folder path; defaults to INBOX.' },
    seen: { type: 'boolean', description: 'true marks it read (default), false marks it unread.' },
  },
  required: ['uid'],
  additionalProperties: false,
});

const SEND_PARAMETERS = Object.freeze({
  type: 'object',
  properties: {
    to: {
      oneOf: [
        { type: 'string', description: 'One recipient address.' },
        { type: 'array', items: { type: 'string' }, description: 'Several recipient addresses (max 50).' },
      ],
      description: 'Recipients. Sent through the same mailbox the plugin reads: the authorization code covers SMTP too.',
    },
    cc: { type: 'array', items: { type: 'string' }, description: 'Carbon-copy addresses (max 50).' },
    bcc: { type: 'array', items: { type: 'string' }, description: 'Blind carbon-copy addresses (max 50).' },
    subject: { type: 'string', description: 'Subject line. Omit for an empty subject; when given it must be non-empty and at most 512 characters.' },
    text: { type: 'string', description: 'Plain-text body. At least one of text or html is required.' },
    html: { type: 'string', description: 'HTML body. At least one of text or html is required.' },
  },
  required: ['to'],
  additionalProperties: false,
});

function defineTool(toolName, description, parameters, operation) {
  return {
    name: toolName,
    description,
    parameters,
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['ok'],
        additionalProperties: true,
      },
      render: (args, value) => [{ type: 'text', text: renderToolValue(value) }],
    },
    async execute(args) {
      try {
        return { ok: true, ...(await operation(args ?? {})) };
      } catch (error) {
        return failureOf(error);
      }
    },
  };
}

/**
 * The five contract tools, built over one service.
 *
 * Each `execute` resolves to a plain JSON value: `{ ok: true, ... }` on success
 * and `{ ok: false, code, reason }` on every failure, so no mail error reaches
 * the agent as a thrown exception.
 *
 * @param {object} service - `createMailService()` result.
 */
export function createMailTools(service) {
  return [
    defineTool(
      'mail_list_folders',
      'List every folder of the configured IMAP mailbox; non-ASCII folder names are decoded from modified UTF-7.',
      { type: 'object', properties: {}, additionalProperties: false },
      () => service.listFolders(),
    ),
    defineTool(
      'mail_list_messages',
      'List message headers of one folder, newest first, with paging, unread-only and date-range filters. Reading never changes the read state.',
      LIST_MESSAGES_PARAMETERS,
      (args) => service.listMessages(args),
    ),
    defineTool(
      'mail_read_message',
      'Read one message: plain-text and HTML bodies, full addresses and the attachment list. It does not mark the message read unless markSeen is true.',
      READ_MESSAGE_PARAMETERS,
      (args) => service.readMessage(args),
    ),
    defineTool(
      'mail_search',
      'Search one folder by unread state, subject, sender and date range; returns UIDs newest first.',
      SEARCH_PARAMETERS,
      (args) => service.search(args),
    ),
    defineTool(
      'mail_mark_read',
      'Mark one message read or unread.',
      MARK_READ_PARAMETERS,
      (args) => service.markRead(args),
    ),
    defineTool(
      'mail_send',
      'Send an email through the configured mailbox over SMTP. The From address is the configured mailbox and its authorization code is reused, so no extra credentials are needed; at least one of text or html is required.',
      SEND_PARAMETERS,
      (args) => service.sendMessage(args),
    ),
  ];
}

function readService(ctx, key) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(key) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Register the five tools; returns whether they were registered now.
 * @param {object} ctx - context that owns the tool registrations.
 * @param {object} service - mail service.
 */
export function registerMailTools(ctx, service) {
  const tools = readService(ctx, 'tools');
  if (tools === null || tools === undefined || typeof tools.register !== 'function') return false;
  const definitions = createMailTools(service);
  ctx.effect(() => {
    const disposers = [];
    try {
      for (const definition of definitions) {
        const dispose = tools.register(definition);
        if (typeof dispose !== 'function') {
          throw new TypeError(`tools.register(${definition.name}) returned no disposer`);
        }
        disposers.push(dispose);
      }
    } catch (error) {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          // The registration failure is the one worth reporting.
        }
      }
      throw error;
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          // Unloading must continue past a broken registration.
        }
      }
    };
  }, 'ecpan-mail tools');
  return true;
}

/* ----------------------------------------------------------------- remote */

/**
 * Expose the masked configuration to the Web panel over the Typert Gateway.
 *
 * The protocol package is imported at runtime: it is an optional peer, and a
 * Host without it must keep working with the plain `ctx.ecpanMail` service (the
 * panel then renders "no Remote" instead of failing to load).
 *
 * The controller is registered under its own Cordis key so that `ctx.ecpanMail`
 * stays the complete service (tools and panel share one object).
 *
 * @returns {Promise<boolean>} whether the Remote was registered.
 */
export async function provideMailRemote(ctx, service, logger) {
  let protocol;
  try {
    protocol = await import('@deepseek-ai/dsh-typert-protocol');
  } catch (error) {
    logger?.warn?.('[ecpan-mail] the Typert protocol peer is unavailable; the panel will not reach the Host', errorText(error));
    return false;
  }
  const { TypertRemoteService, RemoteError } = protocol;
  if (typeof TypertRemoteService !== 'function') return false;

  const knownCodes = new Set(Object.values(CODES));
  const wireNamespace = MAIL_REMOTE_NAMESPACE;

  class EcpanMailController extends TypertRemoteService {
    constructor(host, target) {
      super(host, MAIL_REMOTE_SERVICE_KEY, { namespace: wireNamespace });
      this.mail = target;
    }

    /**
     * Failures thrown from the wire face must keep their `MAIL_*` code: the
     * Gateway folds anything else into `gateway/internal`, and the panel maps
     * codes to user-facing messages. The controller is the wire face only — the
     * plain `ctx.ecpanMail` service still throws the original `MailError` — so
     * translating unconditionally loses nothing for Host-local callers.
     */
    translate(error) {
      if (error?.isDSHRemoteError === true) return error;
      if (typeof RemoteError !== 'function' || !knownCodes.has(error?.code)) return error;
      return new RemoteError(error.code, error.message, {}, { cause: error });
    }

    invoke(operation) {
      try {
        const result = operation();
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
          return Promise.resolve(result).catch((error) => {
            throw this.translate(error);
          });
        }
        return result;
      } catch (error) {
        throw this.translate(error);
      }
    }

    get() {
      return this.invoke(() => this.mail.getConfig());
    }

    save(patch) {
      return this.invoke(() => this.mail.saveConfig(patch));
    }

    clear() {
      return this.invoke(() => this.mail.clearConfig());
    }

    status() {
      return this.invoke(() => this.mail.status());
    }

    probe() {
      return this.invoke(() => this.mail.probe());
    }
  }

  Object.defineProperty(EcpanMailController.prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(MAIL_REMOTE_METHODS.map((method) => Object.freeze({
        method,
        invocation: Object.freeze({ kind: 'direct' }),
      }))),
    }),
  });
  // Constructing a Cordis Service provides it; the instance owns no timers.
  new EcpanMailController(ctx, service);
  return true;
}

/* ------------------------------------------------------------- host entry */

let mailboxModule = null;

async function loadMailbox(options) {
  if (mailboxModule === null) {
    try {
      mailboxModule = await import('./mail/mailbox.mjs');
    } catch (error) {
      throw fail(CODES.COMMAND_FAILED, `the IMAP client is unavailable: ${redact(errorText(error))}`);
    }
  }
  const { createMailbox } = mailboxModule;
  if (typeof createMailbox !== 'function') {
    throw fail(CODES.COMMAND_FAILED, 'the IMAP client module does not export createMailbox()');
  }
  return createMailbox(options);
}

/**
 * Plugin entry.
 *
 * Nothing here is fatal to the Host: a missing storage domain degrades to
 * memory, a missing protocol peer only drops the panel's Remote, and a
 * registration failure is logged by code instead of breaking plugin load.
 */
export async function apply(ctx) {
  const logger = ctx.logger;
  const store = createMailAccountStore({ storageDomain: readService(ctx, 'storageDomain'), logger });
  // `storageDomain` may still be starting when this row loads; adopt it on
  // arrival instead of degrading to memory for the whole process lifetime.
  if (typeof ctx.inject === 'function') {
    void Promise.resolve(ctx.inject(['storageDomain'], (scoped) => {
      const late = scoped.get('storageDomain');
      if (late !== null && late !== undefined && typeof late.open === 'function') store.attach(late);
    })).catch((error) => logger?.warn?.('[ecpan-mail] the storage domain could not be adopted', errorText(error)));
  }
  const service = createMailService({ mailboxFactory: loadMailbox, store, logger });

  ctx.effect(() => () => {
    void service.close();
    void store.close();
  }, 'ecpan-mail connection');

  try {
    ctx.provide('ecpanMail', service);
  } catch (error) {
    logger?.warn?.('[ecpan-mail] ctx.ecpanMail could not be provided', errorText(error));
  }

  try {
    await provideMailRemote(ctx, service, logger);
  } catch (error) {
    logger?.warn?.('[ecpan-mail] registering the mail Remote failed; the panel shows a notice instead', errorText(error));
  }

  try {
    if (!registerMailTools(ctx, service) && typeof ctx.inject === 'function') {
      void Promise.resolve(ctx.inject(['tools'], (scoped) => {
        registerMailTools(scoped, service);
      })).catch((error) => logger?.warn?.('[ecpan-mail] the mail tools were NOT registered', errorText(error)));
    }
  } catch (error) {
    logger?.warn?.('[ecpan-mail] the mail tools were NOT registered', errorText(error));
  }
}
