/**
 * Shape imapflow / mailparser results into the public data model (docs/CONTRACT.md §1).
 *
 * This module is intentionally pure: no network, no clock, no logging. Anything
 * string-valued that crosses the wire (mailbox names, headers, addresses) is
 * normalised here so `mailbox.mjs` can stay focused on IMAP state.
 */

/** Decode one RFC 3501 §5.1.3 modified-UTF-7 mailbox name (e.g. `&Ti1lhw-` -> `中文`). */
export function decodeModifiedUtf7(input) {
  if (typeof input !== 'string' || input.length === 0) return '';
  if (!input.includes('&')) return input;

  let out = '';
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, amp);

    const dash = input.indexOf('-', amp + 1);
    if (dash === -1) {
      // A bare '&' that never terminates a shift is already a decoded name
      // (a literal ampersand) or malformed; keep the rest untouched.
      out += input.slice(amp);
      break;
    }

    const payload = input.slice(amp + 1, dash);
    if (payload === '') {
      out += '&';
      i = dash + 1;
      continue;
    }

    let decoded = null;
    if (/^[A-Za-z0-9+,]+$/.test(payload)) {
      try {
        const bytes = Buffer.from(payload.replace(/,/g, '/'), 'base64');
        // modified UTF-7 carries UTF-16BE code units; a partial trailing
        // unit means the shift is malformed, so leave the original text.
        if (bytes.length >= 2 && bytes.length % 2 === 0) {
          let text = '';
          for (let j = 0; j < bytes.length; j += 2) {
            text += String.fromCharCode((bytes[j] << 8) | bytes[j + 1]);
          }
          decoded = text;
        }
      } catch {
        decoded = null;
      }
    }

    out += decoded === null ? input.slice(amp, dash + 1) : decoded;
    i = dash + 1;
  }
  return out;
}

function flagList(flags) {
  if (!flags) return [];
  if (Array.isArray(flags)) return flags.map(String);
  if (typeof flags[Symbol.iterator] === 'function') return Array.from(flags, String);
  return [];
}

/**
 * Normalise an address list from either imapflow's envelope (`[{name,address}]`)
 * or mailparser's AddressObject (`{value:[{name,address}]}`), including groups.
 */
export function toAddresses(list) {
  if (!list) return [];
  let entries = list;
  if (!Array.isArray(entries) && typeof entries === 'object' && Array.isArray(entries.value)) {
    entries = entries.value;
  } else if (!Array.isArray(entries) && typeof entries === 'object') {
    entries = [entries];
  }
  if (!Array.isArray(entries)) return [];

  const out = [];
  const visit = (entry) => {
    if (!entry) return;
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item);
      return;
    }
    if (typeof entry !== 'object') return;
    // Group syntax: the group header has a `group` array instead of an address.
    if (Array.isArray(entry.group)) {
      for (const member of entry.group) visit(member);
    }
    if (typeof entry.address === 'string' && entry.address.trim() !== '') {
      out.push({
        name: typeof entry.name === 'string' ? entry.name : '',
        address: entry.address.trim().toLowerCase(),
      });
    }
  };
  for (const entry of entries) visit(entry);
  return out;
}

function toIsoDate(value) {
  if (value === undefined || value === null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function toMessageId(value) {
  if (value === undefined || value === null) return null;
  const text = String(value);
  return text === '' ? null : text;
}

function toReferences(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean);
  return [];
}

/**
 * `FolderInfo` from an imapflow ListResponse.
 *
 * imapflow 2.15 exposes the server's original name as `pathAsListed` and the
 * decoded Unicode path/name as `path`/`name`. Older versions exposed the raw
 * value on `path`; both shapes are accepted. `path` in FolderInfo is the raw
 * IMAP spelling so callers can pass it back to openFolder unchanged.
 */
export function shapeFolder(folder) {
  if (!folder || typeof folder !== 'object') {
    return { path: '', name: '', delimiter: '/', flags: [], selectable: true };
  }
  const delimiter = typeof folder.delimiter === 'string' ? folder.delimiter : '/';
  const flags = flagList(folder.flags);
  const rawPath = folder.pathAsListed ?? folder.path ?? '';
  const path = String(rawPath);

  let fallbackName = path;
  if (delimiter && path.includes(delimiter)) {
    const parts = path.split(delimiter);
    fallbackName = parts[parts.length - 1] || path;
  }

  let name;
  if (typeof folder.name === 'string' && folder.name !== '') {
    // imapflow already decoded the name. Only fall back to decoding when the
    // value still carries a modified-UTF-7 shift for non-ASCII text; a plain
    // name that merely contains '&' (e.g. "R&D-Notes") is left untouched.
    const decoded = decodeModifiedUtf7(folder.name);
    name = /[^\x00-\x7F]/.test(decoded) ? decoded : folder.name;
  } else {
    name = decodeModifiedUtf7(fallbackName !== path ? fallbackName : path);
  }

  return {
    path,
    name,
    delimiter,
    flags,
    selectable: !flags.some((flag) => flag.toLowerCase() === '\\noselect'),
  };
}

/** `HeaderSummary` from an imapflow FetchMessageObject. */
export function shapeHeader(msg) {
  const source = msg && typeof msg === 'object' ? msg : {};
  const envelope = source.envelope && typeof source.envelope === 'object' ? source.envelope : {};
  return {
    uid: Number(source.uid ?? 0),
    subject: envelope.subject === undefined || envelope.subject === null ? '' : String(envelope.subject),
    from: toAddresses(envelope.from),
    to: toAddresses(envelope.to),
    date: toIsoDate(envelope.date),
    flags: flagList(source.flags),
    size: Number(source.size ?? 0),
    messageId: toMessageId(envelope.messageId),
  };
}

/** `ParsedMessage` from mailparser's simpleParser output. */
export function shapeParsed(parsed, uid, size) {
  const source = parsed && typeof parsed === 'object' ? parsed : {};
  const attachments = (Array.isArray(source.attachments) ? source.attachments : []).map((attachment, index) => {
    const item = attachment && typeof attachment === 'object' ? attachment : {};
    const filename = typeof item.filename === 'string' && item.filename !== ''
      ? item.filename
      : `attachment-${index}`;
    const byteSize = Number(item.size ?? item.content?.length ?? 0);
    return {
      filename,
      contentType: typeof item.contentType === 'string' && item.contentType !== ''
        ? item.contentType
        : 'application/octet-stream',
      size: Number.isFinite(byteSize) ? byteSize : 0,
      contentId: toMessageId(item.contentId),
      inline: String(item.contentDisposition ?? '').toLowerCase() === 'inline' || item.inline === true,
      index,
    };
  });

  let inReplyTo = null;
  if (Array.isArray(source.inReplyTo)) {
    const joined = source.inReplyTo.filter(Boolean).join(' ');
    inReplyTo = joined === '' ? null : joined;
  } else if (source.inReplyTo !== undefined && source.inReplyTo !== null && source.inReplyTo !== '') {
    inReplyTo = String(source.inReplyTo);
  }

  return {
    uid: Number(uid),
    subject: typeof source.subject === 'string' ? source.subject : '',
    from: toAddresses(source.from),
    to: toAddresses(source.to),
    cc: toAddresses(source.cc),
    date: toIsoDate(source.date),
    messageId: toMessageId(source.messageId),
    inReplyTo,
    references: toReferences(source.references),
    text: typeof source.text === 'string' ? source.text : '',
    html: typeof source.html === 'string' ? source.html : '',
    attachments,
    size: Number(size ?? 0),
  };
}
