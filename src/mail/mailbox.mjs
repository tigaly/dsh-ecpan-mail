/**
 * Mailbox service: one serialized ImapFlow connection wrapped behind the
 * contract from docs/CONTRACT.md §2.
 *
 * Design notes
 * - ImapFlow's `download()` (and `fetchOne({source:true})`) always uses
 *   BODY.PEEK, so reading a message never changes \Seen. `markSeen: true` is
 *   honoured with an explicit UID STORE +\Seen after the body was fetched.
 * - Every operation runs through a promise-chain mutex, so only one IMAP
 *   command is in flight on the connection at a time.
 * - A timed-out operation discards the whole connection; a half-answered
 *   IMAP stream cannot be reused safely.
 * - Error reasons only ever contain redacted server text; the configured
 *   password is additionally scrubbed from every reason.
 */

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { CODES, fail, redact, MailError } from './errors.mjs';
import { shapeFolder, shapeHeader, shapeParsed, decodeModifiedUtf7 } from './shape.mjs';

/** Default body read budget. Large mails are truncated and flagged instead of buffered whole. */
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const HEADER_QUERY = Object.freeze({ uid: true, envelope: true, flags: true, size: true });

function invalid(reason) {
  return fail(CODES.INVALID_ARGUMENT, reason);
}

function positiveTimeout(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(`${name} must be a positive number`);
  }
  return Math.floor(value);
}

function parseDate(value, name) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw invalid(`${name} is not a valid date`);
    return value;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw invalid(`${name} must be an ISO date string`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalid(`${name} is not a valid date`);
  return date;
}

function assertUid(uid) {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw invalid('uid must be a positive integer');
  }
  return uid;
}

function assertOptions(options, name = 'options') {
  if (options === undefined || options === null) return {};
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw invalid(`${name} must be an object`);
  }
  return options;
}

/**
 * @param {object} config
 * @param {string} config.host
 * @param {number} config.port
 * @param {boolean} [config.secure=false]
 * @param {string} config.user
 * @param {string} config.password
 * @param {number} [config.connectTimeoutMs=15000]
 * @param {number} [config.commandTimeoutMs=30000]
 * @param {{debug?:Function,info?:Function,warn?:Function,error?:Function}} [config.logger]
 */
export function createMailbox(config = {}) {
  const {
    host,
    port,
    secure = false,
    user,
    password,
    logger,
  } = config ?? {};

  if (typeof host !== 'string' || host.trim() === '') throw invalid('host is required');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid('port must be an integer between 1 and 65535');
  if (typeof user !== 'string' || user === '') throw invalid('user is required');
  if (typeof password !== 'string' || password === '') throw invalid('password is required');

  const connectTimeoutMs = positiveTimeout(config.connectTimeoutMs, 15000, 'connectTimeoutMs');
  const commandTimeoutMs = positiveTimeout(config.commandTimeoutMs, 30000, 'commandTimeoutMs');

  let client = null;
  let currentFolder = null;
  let chain = Promise.resolve();

  function log(level, message) {
    const fn = logger && typeof logger[level] === 'function' ? logger[level] : null;
    if (!fn) return;
    try {
      fn.call(logger, message);
    } catch {
      // Logging must never break mail handling.
    }
  }

  function sanitize(error) {
    let raw;
    if (error instanceof MailError) raw = error.reason || error.message;
    else if (error && typeof error === 'object') raw = error.responseText || error.message || String(error);
    else raw = String(error ?? '');
    let safe = redact(String(raw ?? ''));
    if (password) safe = safe.split(password).join('***');
    return safe.slice(0, 500);
  }

  function mapError(error, phase) {
    if (error instanceof MailError) return error;
    const reason = sanitize(error);
    const errCode = error && typeof error === 'object' ? String(error.code ?? '') : '';
    const serverCode = error && typeof error === 'object' ? String(error.serverResponseCode ?? '') : '';
    const responseText = error && typeof error === 'object' ? String(error.responseText ?? '') : '';
    const message = error && typeof error === 'object' ? String(error.message ?? '') : String(error ?? '');
    const details = `${errCode} ${serverCode} ${responseText} ${message}`;

    if (errCode === 'ETIMEOUT' || errCode === 'LockTimeout' || /timed?\s*out/i.test(`${message} ${responseText}`)) {
      return fail(CODES.TIMEOUT, reason || 'operation timed out', { cause: error });
    }
    if (
      (error && typeof error === 'object' && error.authenticationFailed) ||
      serverCode === 'AUTHENTICATIONFAILED' ||
      serverCode === 'AUTHORIZATIONFAILED' ||
      /authentication failed|login failed|invalid credentials/i.test(details)
    ) {
      return fail(CODES.AUTH_FAILED, reason || 'authentication failed', { cause: error });
    }
    if (/^(ERR_TLS|ERR_SSL)/.test(errCode) || /certificate|self[- ]signed|handshake|ssl|tls/i.test(details)) {
      return fail(CODES.TLS_FAILED, reason || 'TLS handshake failed', { cause: error });
    }
    if (phase === 'connect') {
      return fail(CODES.CONNECT_FAILED, reason || 'connection failed', { cause: error });
    }
    if (
      (error && typeof error === 'object' && error.mailboxMissing) ||
      serverCode === 'NONEXISTENT' ||
      /mailbox.*(does not exist|not found|doesn't exist)|no such mailbox/i.test(`${responseText} ${message}`)
    ) {
      return fail(CODES.FOLDER_NOT_FOUND, reason || 'folder not found', { cause: error });
    }
    if (
      /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNABORTED|EPIPE)$/.test(errCode) ||
      errCode === 'NoConnection' ||
      errCode === 'EConnectionClosed' ||
      /connection (closed|lost|not available)|not connected/i.test(message)
    ) {
      return fail(CODES.CONNECT_FAILED, reason || 'connection lost', { cause: error });
    }
    return fail(CODES.COMMAND_FAILED, reason || 'command failed', { cause: error });
  }

  function discardConnection() {
    const old = client;
    client = null;
    currentFolder = null;
    if (old) {
      try {
        old.close();
      } catch {
        // Already closed.
      }
    }
  }

  function withTimeout(promise, ms, what) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(fail(CODES.TIMEOUT, `${what} timed out after ${ms}ms`));
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  /** Serialize one operation behind the connection mutex. */
  function serialize(task) {
    const run = chain.then(task, task);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  function assertConnected() {
    if (!client || !client.usable || !client.authenticated) {
      if (client) discardConnection();
      throw fail(CODES.NOT_CONNECTED, 'not connected');
    }
    return client;
  }

  /**
   * Run one command: serialize, enforce commandTimeoutMs, map errors and
   * discard the connection when it is no longer trustworthy.
   */
  function command(what, fn) {
    return serialize(async () => {
      try {
        return await withTimeout(Promise.resolve().then(fn), commandTimeoutMs, what);
      } catch (error) {
        const mapped = mapError(error, 'command');
        if (
          mapped.code === CODES.TIMEOUT ||
          mapped.code === CODES.CONNECT_FAILED ||
          mapped.code === CODES.TLS_FAILED ||
          mapped.code === CODES.AUTH_FAILED
        ) {
          discardConnection();
        }
        throw mapped;
      }
    });
  }

  /**
   * Select the current folder (default INBOX) under a lock for the duration of
   * `fn`, then release it.
   */
  async function withFolder(c, fn) {
    const folder = currentFolder ?? { path: 'INBOX', imapPath: 'INBOX', readOnly: false };
    const lock = await c.getMailboxLock(folder.imapPath, { readOnly: folder.readOnly });
    try {
      return await fn(folder);
    } finally {
      try {
        lock.release();
      } catch {
        // The connection may already be gone.
      }
    }
  }

  async function connect() {
    return serialize(async () => {
      if (client && client.usable && client.authenticated) {
        return {
          greeting: typeof client.greeting === 'string' ? client.greeting : '',
          capabilities: [...client.capabilities.keys()].map(String),
        };
      }
      discardConnection();

      const c = new ImapFlow({
        host,
        port,
        secure: secure === true,
        auth: { user, pass: password },
        logger: false,
        tls: { rejectUnauthorized: false },
        connectionTimeout: connectTimeoutMs,
        greetingTimeout: connectTimeoutMs,
      });
      c.on('error', (error) => {
        const reason = sanitize(error);
        if (reason) log('warn', `ecpan-mail: connection error: ${reason}`);
      });
      client = c;
      try {
        await withTimeout(c.connect(), connectTimeoutMs, 'connect');
        currentFolder = null;
        log('debug', 'ecpan-mail: connected');
        return {
          greeting: typeof c.greeting === 'string' ? c.greeting : '',
          capabilities: [...c.capabilities.keys()].map(String),
        };
      } catch (error) {
        discardConnection();
        throw mapError(error, 'connect');
      }
    });
  }

  async function listFolders() {
    return command('listFolders', async () => {
      const c = assertConnected();
      const folders = await c.list();
      return (Array.isArray(folders) ? folders : []).map(shapeFolder);
    });
  }

  async function openFolder(path, options) {
    if (typeof path !== 'string' || path === '') throw invalid('folder path must be a non-empty string');
    const opts = assertOptions(options);
    const readOnly = opts.readOnly === true;

    return command('openFolder', async () => {
      const c = assertConnected();
      // FolderInfo.path is the raw IMAP spelling (possibly modified UTF-7);
      // ImapFlow wants the decoded Unicode path and re-encodes it on the wire.
      const imapPath = decodeModifiedUtf7(path);
      const lock = await c.getMailboxLock(imapPath, { readOnly });
      try {
        const mailbox = c.mailbox;
        if (!mailbox) throw fail(CODES.FOLDER_NOT_FOUND, `folder ${path} not found`);
        // SELECT's UNSEEN is a sequence number, not a count; ask the server.
        const unseen = await c.search({ seen: false }, { uid: true });
        const status = {
          path,
          exists: Number(mailbox.exists ?? 0),
          recent: Number(mailbox.recent ?? 0),
          unseen: Array.isArray(unseen) ? unseen.length : 0,
          uidValidity: Number(mailbox.uidValidity ?? 0),
          uidNext: Number(mailbox.uidNext ?? 0),
        };
        currentFolder = { path, imapPath, readOnly };
        return status;
      } finally {
        try {
          lock.release();
        } catch {
          // The connection may already be gone.
        }
      }
    });
  }

  async function listMessages(options) {
    const opts = assertOptions(options);
    const offset = opts.offset === undefined ? 0 : opts.offset;
    if (!Number.isInteger(offset) || offset < 0) throw invalid('offset must be a non-negative integer');
    let limit = opts.limit === undefined ? DEFAULT_LIMIT : opts.limit;
    if (!Number.isInteger(limit) || limit < 1) throw invalid('limit must be a positive integer');
    limit = Math.min(limit, MAX_LIMIT);
    if (opts.unreadOnly !== undefined && typeof opts.unreadOnly !== 'boolean') {
      throw invalid('unreadOnly must be a boolean');
    }
    const unreadOnly = opts.unreadOnly === true;
    const since = parseDate(opts.since, 'since');
    const before = parseDate(opts.before, 'before');
    const filtered = unreadOnly || since !== null || before !== null;

    return command('listMessages', async () => {
      const c = assertConnected();
      return withFolder(c, async () => {
        if (filtered) {
          const query = {};
          if (unreadOnly) query.seen = false;
          if (since) query.since = since;
          if (before) query.before = before;
          const found = await c.search(query, { uid: true });
          const uids = (Array.isArray(found) ? found : []).map(Number).sort((a, b) => b - a);
          const total = uids.length;
          if (offset >= total) return { total, messages: [] };
          const wanted = uids.slice(offset, offset + limit);
          if (wanted.length === 0) return { total, messages: [] };
          const rows = await c.fetchAll(wanted.join(','), HEADER_QUERY, { uid: true });
          return {
            total,
            messages: (Array.isArray(rows) ? rows : []).map(shapeHeader).sort((a, b) => b.uid - a.uid),
          };
        }

        // Unfiltered: IMAP sequence numbers follow ascending UID order in the
        // selected mailbox, so the newest page is a suffix sequence window.
        // This fetches only the requested page, never the whole mailbox.
        const total = Number(c.mailbox?.exists ?? 0);
        if (offset >= total) return { total, messages: [] };
        const count = Math.min(limit, total - offset);
        const seqEnd = total - offset;
        const seqStart = seqEnd - count + 1;
        const rows = await c.fetchAll(`${seqStart}:${seqEnd}`, HEADER_QUERY);
        return {
          total,
          messages: (Array.isArray(rows) ? rows : []).map(shapeHeader).sort((a, b) => b.uid - a.uid),
        };
      });
    });
  }

  async function fetchMessage(uid, options) {
    assertUid(uid);
    const opts = assertOptions(options);
    if (opts.markSeen !== undefined && typeof opts.markSeen !== 'boolean') {
      throw invalid('markSeen must be a boolean');
    }
    const markSeen = opts.markSeen === true;
    const maxBytes = opts.maxBytes === undefined ? DEFAULT_MAX_BYTES : opts.maxBytes;
    if (!Number.isInteger(maxBytes) || maxBytes < 1) throw invalid('maxBytes must be a positive integer');

    return command('fetchMessage', async () => {
      const c = assertConnected();
      return withFolder(c, async () => {
        const meta = await c.fetchOne(String(uid), { uid: true, size: true }, { uid: true });
        if (!meta) throw fail(CODES.MESSAGE_NOT_FOUND, `message ${uid} not found`);

        // download() uses BODY.PEEK under the hood and streams in chunks,
        // stopping at maxBytes; the mailbox stays untouched.
        const download = await c.download(String(uid), undefined, { uid: true, maxBytes });
        if (!download || !download.content) {
          throw fail(CODES.MESSAGE_NOT_FOUND, `message ${uid} not found`);
        }

        const chunks = [];
        let received = 0;
        try {
          for await (const chunk of download.content) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const remaining = maxBytes - received;
            if (remaining <= 0) break;
            if (buffer.length > remaining) {
              chunks.push(buffer.subarray(0, remaining));
              received += remaining;
              break;
            }
            chunks.push(buffer);
            received += buffer.length;
          }
        } catch (error) {
          throw mapError(error, 'command');
        }
        const raw = Buffer.concat(chunks, received);
        const fullSize = Number(meta.size ?? download.meta?.expectedSize ?? raw.length);
        // Only a read that actually hit the cap counts as truncated; a server
        // that re-encodes line endings can deliver a few bytes fewer than
        // RFC822.SIZE without the message being incomplete.
        const truncated = received >= maxBytes && fullSize > received;

        let parsed;
        try {
          // Keep `text` and `html` as the parts that were actually present:
          // don't let mailparser synthesise one from the other.
          parsed = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true });
        } catch (error) {
          throw fail(CODES.DECODE_FAILED, sanitize(error) || 'failed to parse message', { cause: error });
        }

        if (markSeen) {
          const updated = await c.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
          if (updated === false) throw fail(CODES.COMMAND_FAILED, 'failed to mark message as seen');
        }

        const message = shapeParsed(parsed, uid, fullSize);
        message.truncated = truncated;
        return message;
      });
    });
  }

  async function setFlags(uid, options) {
    assertUid(uid);
    const opts = assertOptions(options);
    const add = opts.add === undefined ? [] : opts.add;
    const remove = opts.remove === undefined ? [] : opts.remove;
    for (const [name, list] of [['add', add], ['remove', remove]]) {
      if (!Array.isArray(list) || list.some((flag) => typeof flag !== 'string' || flag === '')) {
        throw invalid(`${name} must be an array of non-empty flag strings`);
      }
    }
    if (add.length === 0 && remove.length === 0) throw invalid('add or remove flags are required');

    return command('setFlags', async () => {
      const c = assertConnected();
      return withFolder(c, async () => {
        const found = await c.fetchOne(String(uid), { uid: true, flags: true }, { uid: true });
        if (!found) throw fail(CODES.MESSAGE_NOT_FOUND, `message ${uid} not found`);
        if (add.length > 0) {
          const ok = await c.messageFlagsAdd(String(uid), add, { uid: true });
          if (ok === false) throw fail(CODES.COMMAND_FAILED, 'failed to add flags');
        }
        if (remove.length > 0) {
          const ok = await c.messageFlagsRemove(String(uid), remove, { uid: true });
          if (ok === false) throw fail(CODES.COMMAND_FAILED, 'failed to remove flags');
        }
      });
    });
  }

  async function search(options) {
    const opts = assertOptions(options);
    const query = {};
    let conditions = 0;

    if (opts.unseenOnly !== undefined && typeof opts.unseenOnly !== 'boolean') {
      throw invalid('unseenOnly must be a boolean');
    }
    if (opts.unseenOnly === true) {
      query.seen = false;
      conditions += 1;
    }

    for (const key of ['subject', 'from']) {
      if (opts[key] !== undefined) {
        if (typeof opts[key] !== 'string' || opts[key].trim() === '') {
          throw invalid(`${key} must be a non-empty string`);
        }
        query[key] = opts[key];
        conditions += 1;
      }
    }

    for (const key of ['since', 'before']) {
      const date = parseDate(opts[key], key);
      if (date) {
        query[key] = date;
        conditions += 1;
      }
    }

    if (conditions === 0) {
      throw invalid('at least one search condition is required');
    }

    return command('search', async () => {
      const c = assertConnected();
      return withFolder(c, async () => {
        const found = await c.search(query, { uid: true });
        const uids = (Array.isArray(found) ? found : []).map(Number).sort((a, b) => b - a);
        return { uids };
      });
    });
  }

  async function close() {
    return serialize(async () => {
      const old = client;
      client = null;
      currentFolder = null;
      if (!old) return;
      try {
        await withTimeout(old.logout(), Math.min(commandTimeoutMs, 5000), 'logout');
      } catch {
        try {
          old.close();
        } catch {
          // Already gone.
        }
      }
    });
  }

  return {
    connect,
    listFolders,
    openFolder,
    listMessages,
    fetchMessage,
    setFlags,
    search,
    close,
  };
}
