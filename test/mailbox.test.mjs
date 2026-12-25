import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import Hoodiecrow from 'hoodiecrow-imap';
import { createMailbox } from '../src/mail/mailbox.mjs';
import { CODES } from '../src/mail/errors.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CRLF = '\r\n';

function b64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

/** RFC 2047 encoded-word for a UTF-8 header value. */
function encWord(text) {
  return `=?UTF-8?B?${b64(text)}?=`;
}

function simpleRaw({ subject, from, to, date, messageId, cc, inReplyTo, references, text = 'simple body' }) {
  const lines = [`Subject: ${subject}`, `From: ${from}`, `To: ${to}`];
  if (cc) lines.push(`Cc: ${cc}`);
  lines.push(`Date: ${date}`);
  lines.push(`Message-ID: ${messageId}`);
  if (inReplyTo) lines.push(`In-Reply-To: ${inReplyTo}`);
  if (references) lines.push(`References: ${references}`);
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset=utf-8');
  lines.push('Content-Transfer-Encoding: 8bit');
  lines.push('');
  lines.push(text);
  lines.push('');
  return Buffer.from(lines.join(CRLF), 'utf8');
}

function richRaw() {
  const filename = encWord('文件.bin');
  const lines = [
    `Subject: ${encWord('中文主题')}`,
    `From: ${encWord('张三')} <Zhang@Example.com>`,
    'To: li@example.com',
    'Cc: cc@example.com',
    'Date: Mon, 01 Jan 2024 08:00:00 +0800',
    'Message-ID: <rich@example.com>',
    'In-Reply-To: <parent@example.com>',
    'References: <ref1@example.com> <ref2@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix-boundary"',
    '',
    '--mix-boundary',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64('你好，正文'),
    '--mix-boundary',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Hello HTML</p>',
    '--mix-boundary',
    `Content-Type: application/octet-stream; name="${filename}"`,
    `Content-Disposition: attachment; filename="${filename}"`,
    'Content-Transfer-Encoding: base64',
    'Content-ID: <att-1@example.com>',
    '',
    Buffer.from([1, 2, 3, 4]).toString('base64'),
    '--mix-boundary',
    'Content-Type: image/png; name="logo.png"',
    'Content-Disposition: inline; filename="logo.png"',
    'Content-Transfer-Encoding: base64',
    'Content-ID: <logo@example.com>',
    '',
    Buffer.from([137, 80, 78, 71]).toString('base64'),
    '--mix-boundary--',
    '',
  ];
  return Buffer.from(lines.join(CRLF), 'utf8');
}

function bigRaw() {
  const payload = Buffer.alloc(6000, 7);
  const encoded = payload.toString('base64').replace(/(.{76})/g, `$1${CRLF}`);
  const lines = [
    'Subject: Big mail',
    'From: sender@example.com',
    'To: receiver@example.com',
    'Date: Fri, 05 Jan 2024 00:00:00 +0000',
    'Message-ID: <big@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="big-boundary"',
    '',
    '--big-boundary',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'hello body',
    '--big-boundary',
    'Content-Type: application/octet-stream; name="big.bin"',
    'Content-Disposition: attachment; filename="big.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    encoded,
    '--big-boundary--',
    '',
  ];
  return Buffer.from(lines.join(CRLF), 'utf8');
}

function inboxMessages() {
  return [
    {
      uid: 101,
      flags: [],
      internaldate: new Date('2024-01-01T00:00:00Z'),
      raw: richRaw(),
    },
    {
      uid: 205,
      flags: ['\\Seen'],
      internaldate: new Date('2024-01-02T00:00:00Z'),
      raw: simpleRaw({
        subject: 'Weekly Report',
        from: 'Li Wei <li@example.com>',
        to: 'zhang@example.com',
        date: 'Tue, 02 Jan 2024 09:00:00 +0800',
        messageId: '<weekly@example.com>',
        text: 'weekly body',
      }),
    },
    {
      uid: 309,
      flags: [],
      internaldate: new Date('2024-01-03T00:00:00Z'),
      raw: simpleRaw({
        subject: 'Another unread',
        from: 'Wang <wang@example.com>',
        to: 'li@example.com',
        date: 'Wed, 03 Jan 2024 09:00:00 +0800',
        messageId: '<unread@example.com>',
        text: 'unread body',
      }),
    },
    {
      uid: 412,
      flags: ['\\Seen'],
      internaldate: new Date('2024-01-04T00:00:00Z'),
      raw: simpleRaw({
        subject: 'Old read',
        from: 'li@example.com',
        to: 'li@example.com',
        date: 'Thu, 04 Jan 2024 09:00:00 +0800',
        messageId: '<old@example.com>',
        text: 'old body',
      }),
    },
  ];
}

function storageWith(messages = inboxMessages()) {
  const folders = {
    Sent: { messages: [] },
    // modified UTF-7 for 中文
    '&Ti1lhw-': { messages: [] },
    Archive: { flags: ['\\Noselect'], messages: [] },
  };
  return {
    INBOX: { messages },
    '': { separator: '/', folders },
  };
}

// ---------------------------------------------------------------------------
// Helpers — every test gets its own hoodiecrow listening on 127.0.0.1:0
// ---------------------------------------------------------------------------

async function startServer(storage = storageWith()) {
  const server = new Hoodiecrow({ plugins: ['ID'], storage });
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.server.removeListener('error', onError);
      resolve();
    });
  });
  return { server, port: server.server.address().port };
}

function stopServer(server) {
  return new Promise((resolve) => {
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

function makeMailbox(port, overrides = {}) {
  return createMailbox({
    host: '127.0.0.1',
    port,
    secure: false,
    user: 'testuser',
    password: 'testpass',
    ...overrides,
  });
}

async function withMailbox(storage, fn, overrides = {}) {
  const { server, port } = await startServer(storage);
  const mailbox = makeMailbox(port, overrides);
  try {
    await fn(mailbox, { server, port });
  } finally {
    try {
      await mailbox.close();
    } catch {
      // best effort cleanup
    }
    await stopServer(server);
  }
}

async function flagsOf(mailbox, uid) {
  const { messages } = await mailbox.listMessages({ limit: 100 });
  const found = messages.find((message) => message.uid === uid);
  assert.ok(found, `message ${uid} should be listed`);
  return found.flags;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('listFolders 解码中文文件夹并返回 FolderInfo 字段', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    const conn = await mailbox.connect();
    assert.equal(typeof conn.greeting, 'string');
    assert.ok(Array.isArray(conn.capabilities));
    assert.ok(conn.capabilities.some((capability) => capability.toUpperCase() === 'IMAP4REV1'));
    assert.deepEqual(await mailbox.connect(), conn, 'connect should be idempotent');

    const folders = await mailbox.listFolders();
    assert.ok(folders.length >= 4);

    const inbox = folders.find((folder) => folder.path === 'INBOX');
    assert.ok(inbox);
    assert.equal(inbox.name, 'INBOX');
    assert.equal(inbox.delimiter, '/');
    assert.ok(inbox.flags.includes('\\HasNoChildren'));
    assert.equal(inbox.selectable, true);

    const chinese = folders.find((folder) => folder.path === '&Ti1lhw-');
    assert.ok(chinese, 'raw modified-UTF-7 folder path should be listed');
    assert.equal(chinese.name, '中文');
    assert.equal(chinese.delimiter, '/');
    assert.ok(chinese.flags.includes('\\HasNoChildren'));
    assert.equal(chinese.selectable, true);

    const sent = folders.find((folder) => folder.path === 'Sent');
    assert.equal(sent.name, 'Sent');

    const noselect = folders.find((folder) => folder.path === 'Archive');
    assert.ok(noselect);
    assert.ok(noselect.flags.includes('\\Noselect'));
    assert.equal(noselect.selectable, false);

    // Opening the raw modified-UTF-7 path must switch to the decoded mailbox.
    const chineseStatus = await mailbox.openFolder('&Ti1lhw-');
    assert.equal(chineseStatus.path, '&Ti1lhw-');
    assert.equal(chineseStatus.exists, 0);
    assert.equal(chineseStatus.unseen, 0);
    const empty = await mailbox.listMessages();
    assert.deepEqual(empty, { total: 0, messages: [] });

    const status = await mailbox.openFolder('INBOX');
    assert.equal(status.path, 'INBOX');
    assert.equal(status.exists, 4);
    assert.equal(status.unseen, 2, 'unseen is a count, not the first unseen sequence number');
    assert.equal(status.uidValidity, 1);
    assert.equal(status.uidNext, 413);
    assert.equal(typeof status.uidValidity, 'number');
    assert.equal(typeof status.uidNext, 'number');
    assert.equal(typeof status.recent, 'number');
  });
});

test('listMessages 按 UID 倒序并支持分页、未读与日期过滤', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    const all = await mailbox.listMessages();
    assert.equal(all.total, 4);
    assert.deepEqual(all.messages.map((m) => m.uid), [412, 309, 205, 101]);

    const rich = all.messages.find((m) => m.uid === 101);
    assert.equal(rich.subject, '中文主题');
    assert.deepEqual(rich.from, [{ name: '张三', address: 'zhang@example.com' }]);
    assert.deepEqual(rich.to, [{ name: '', address: 'li@example.com' }]);
    assert.equal(rich.date, '2024-01-01T00:00:00.000Z');
    assert.deepEqual(rich.flags, []);
    assert.equal(rich.messageId, '<rich@example.com>');
    assert.ok(rich.size > 0);

    const read = all.messages.find((m) => m.uid === 205);
    assert.ok(read.flags.includes('\\Seen'));

    const page = await mailbox.listMessages({ offset: 1, limit: 2 });
    assert.equal(page.total, 4);
    assert.deepEqual(page.messages.map((m) => m.uid), [309, 205]);

    const tail = await mailbox.listMessages({ offset: 3, limit: 2 });
    assert.equal(tail.total, 4);
    assert.deepEqual(tail.messages.map((m) => m.uid), [101]);

    const beyond = await mailbox.listMessages({ offset: 4, limit: 2 });
    assert.deepEqual(beyond, { total: 4, messages: [] });

    const unread = await mailbox.listMessages({ unreadOnly: true });
    assert.equal(unread.total, 2);
    assert.deepEqual(unread.messages.map((m) => m.uid), [309, 101]);

    const since = await mailbox.listMessages({ since: '2024-01-02T00:00:00.000Z' });
    assert.equal(since.total, 3);
    assert.deepEqual(since.messages.map((m) => m.uid), [412, 309, 205]);

    const before = await mailbox.listMessages({ before: '2024-01-03T00:00:00.000Z' });
    assert.equal(before.total, 2);
    assert.deepEqual(before.messages.map((m) => m.uid), [205, 101]);

    const window = await mailbox.listMessages({
      since: '2024-01-02T00:00:00.000Z',
      before: '2024-01-03T00:00:00.000Z',
    });
    assert.equal(window.total, 1);
    assert.deepEqual(window.messages.map((m) => m.uid), [205]);

    const unreadPage = await mailbox.listMessages({ unreadOnly: true, offset: 1, limit: 1 });
    assert.equal(unreadPage.total, 2);
    assert.deepEqual(unreadPage.messages.map((m) => m.uid), [101]);

    await assert.rejects(mailbox.listMessages({ limit: 0 }), (err) => err.code === CODES.INVALID_ARGUMENT);
    await assert.rejects(mailbox.listMessages({ offset: -1 }), (err) => err.code === CODES.INVALID_ARGUMENT);
    await assert.rejects(mailbox.listMessages({ since: 'not-a-date' }), (err) => err.code === CODES.INVALID_ARGUMENT);
  });
});

test('listMessages 默认 limit 20、上限 100，大 offset 只取所需窗口', async () => {
  const messages = Array.from({ length: 105 }, (_, i) => {
    const n = i + 1;
    return {
      uid: n,
      flags: [],
      internaldate: new Date(Date.UTC(2024, 0, 1, 0, 0, n)),
      raw: simpleRaw({
        subject: `Message ${n}`,
        from: 'a@example.com',
        to: 'b@example.com',
        date: 'Mon, 01 Jan 2024 00:00:00 +0000',
        messageId: `<m${n}@example.com>`,
        text: `body ${n}`,
      }),
    };
  });

  await withMailbox(storageWith(messages), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    const defaults = await mailbox.listMessages();
    assert.equal(defaults.total, 105);
    assert.equal(defaults.messages.length, 20);
    assert.deepEqual(defaults.messages.map((m) => m.uid), Array.from({ length: 20 }, (_, i) => 105 - i));

    const capped = await mailbox.listMessages({ limit: 500 });
    assert.equal(capped.total, 105);
    assert.equal(capped.messages.length, 100);
    assert.equal(capped.messages[0].uid, 105);
    assert.equal(capped.messages[99].uid, 6);

    const deep = await mailbox.listMessages({ offset: 100, limit: 20 });
    assert.equal(deep.total, 105);
    assert.deepEqual(deep.messages.map((m) => m.uid), [5, 4, 3, 2, 1]);

    const middle = await mailbox.listMessages({ offset: 3, limit: 2 });
    assert.deepEqual(middle.messages.map((m) => m.uid), [102, 101]);

    const empty = await mailbox.listMessages({ offset: 1000, limit: 20 });
    assert.deepEqual(empty, { total: 105, messages: [] });
  });
});

test('fetchMessage 解析中文主题、正文与附件元数据，默认读后仍未读', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    const before = await flagsOf(mailbox, 101);
    assert.equal(before.includes('\\Seen'), false, 'message 101 starts unread');

    const message = await mailbox.fetchMessage(101);
    assert.equal(message.uid, 101);
    assert.equal(message.subject, '中文主题');
    assert.deepEqual(message.from, [{ name: '张三', address: 'zhang@example.com' }]);
    assert.deepEqual(message.to, [{ name: '', address: 'li@example.com' }]);
    assert.deepEqual(message.cc, [{ name: '', address: 'cc@example.com' }]);
    assert.equal(message.date, '2024-01-01T00:00:00.000Z');
    assert.equal(message.messageId, '<rich@example.com>');
    assert.equal(message.inReplyTo, '<parent@example.com>');
    assert.deepEqual(message.references, ['<ref1@example.com>', '<ref2@example.com>']);
    assert.ok(message.text.includes('你好，正文'));
    assert.ok(message.html.includes('<p>Hello HTML</p>'));
    assert.equal(message.truncated, false);
    assert.ok(message.size > 0);

    assert.equal(message.attachments.length, 2);
    assert.deepEqual(message.attachments[0], {
      filename: '文件.bin',
      contentType: 'application/octet-stream',
      size: 4,
      contentId: '<att-1@example.com>',
      inline: false,
      index: 0,
    });
    assert.deepEqual(message.attachments[1], {
      filename: 'logo.png',
      contentType: 'image/png',
      size: 4,
      contentId: '<logo@example.com>',
      inline: true,
      index: 1,
    });

    const after = await flagsOf(mailbox, 101);
    assert.equal(after.includes('\\Seen'), false, 'reading without markSeen must not set \\Seen');
    assert.deepEqual(after, before);

    // A second plain read is also side-effect free (protects against a mutation
    // that only marks seen on the first call).
    await mailbox.fetchMessage(101);
    const afterSecond = await flagsOf(mailbox, 101);
    assert.equal(afterSecond.includes('\\Seen'), false);

    await assert.rejects(mailbox.fetchMessage(9999), (err) => err.code === CODES.MESSAGE_NOT_FOUND);
    await assert.rejects(mailbox.fetchMessage('101'), (err) => err.code === CODES.INVALID_ARGUMENT);
  });
});

test('fetchMessage markSeen:true 时显式标记为已读', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    const before = await flagsOf(mailbox, 309);
    assert.equal(before.includes('\\Seen'), false);

    const message = await mailbox.fetchMessage(309, { markSeen: true });
    assert.equal(message.uid, 309);
    assert.equal(message.subject, 'Another unread');
    assert.ok(message.text.includes('unread body'));

    const after = await flagsOf(mailbox, 309);
    assert.ok(after.includes('\\Seen'), 'markSeen:true must set \\Seen');

    const unread = await mailbox.listMessages({ unreadOnly: true });
    assert.deepEqual(unread.messages.map((m) => m.uid), [101]);
  });
});

test('fetchMessage 超过字节上限时截断并标记 truncated', async () => {
  const storage = storageWith([
    {
      uid: 55,
      flags: [],
      internaldate: new Date('2024-01-05T00:00:00Z'),
      raw: bigRaw(),
    },
  ]);

  await withMailbox(storage, async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    const cut = await mailbox.fetchMessage(55, { maxBytes: 400 });
    assert.equal(cut.uid, 55);
    assert.equal(cut.subject, 'Big mail');
    assert.equal(cut.truncated, true);
    assert.ok(cut.size > 400, 'size should report the full message size');
    assert.equal((await flagsOf(mailbox, 55)).includes('\\Seen'), false);

    const full = await mailbox.fetchMessage(55, { maxBytes: 100000 });
    assert.equal(full.truncated, false);
    assert.equal(full.subject, 'Big mail');
    assert.ok(full.text.includes('hello body'));
    assert.equal(full.attachments.length, 1);
    assert.equal(full.attachments[0].filename, 'big.bin');
    assert.equal(full.attachments[0].contentType, 'application/octet-stream');
    assert.equal(full.attachments[0].size, 6000);
    assert.equal(full.attachments[0].inline, false);
    assert.equal(full.attachments[0].index, 0);
    assert.equal((await flagsOf(mailbox, 55)).includes('\\Seen'), false);

    await assert.rejects(mailbox.fetchMessage(55, { maxBytes: 0 }), (err) => err.code === CODES.INVALID_ARGUMENT);
  });
});

test('密码错误返回 MAIL_AUTH_FAILED 且错误中不含密码', async () => {
  const secret = 'super-secret-password-xyz';
  const { server, port } = await startServer();
  const mailbox = makeMailbox(port, { password: secret });
  try {
    await assert.rejects(mailbox.connect(), (err) => {
      assert.equal(err.name, 'MailError');
      assert.equal(err.code, CODES.AUTH_FAILED);
      assert.ok(!String(err.message).includes(secret));
      assert.ok(!String(err.reason).includes(secret));
      assert.ok(!JSON.stringify(err.toJSON()).includes(secret));
      return true;
    });
  } finally {
    await mailbox.close();
    await stopServer(server);
  }
});

test('连接被拒绝返回 MAIL_CONNECT_FAILED', async () => {
  // Start a real hoodiecrow, then stop it so its port is guaranteed closed.
  const { server, port } = await startServer();
  await stopServer(server);
  const secret = 'another-secret-pass-123';
  const mailbox = makeMailbox(port, { password: secret });
  try {
    await assert.rejects(mailbox.connect(), (err) => {
      assert.equal(err.name, 'MailError');
      assert.equal(err.code, CODES.CONNECT_FAILED);
      assert.ok(!String(err.message).includes(secret));
      assert.ok(!String(err.reason).includes(secret));
      return true;
    });
  } finally {
    await mailbox.close();
  }
});

test('TLS 握手失败返回 MAIL_TLS_FAILED', async () => {
  const { server, port } = await startServer();
  const mailbox = makeMailbox(port, { secure: true, connectTimeoutMs: 3000 });
  try {
    await assert.rejects(mailbox.connect(), (err) => {
      assert.equal(err.code, CODES.TLS_FAILED);
      return true;
    });
  } finally {
    await mailbox.close();
    await stopServer(server);
  }
});

test('文件夹不存在与邮件不存在返回对应错误码', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await assert.rejects(mailbox.openFolder('NoSuchFolder'), (err) => err.code === CODES.FOLDER_NOT_FOUND);

    await mailbox.openFolder('INBOX');
    await assert.rejects(mailbox.fetchMessage(9999), (err) => err.code === CODES.MESSAGE_NOT_FOUND);
    await assert.rejects(
      mailbox.setFlags(9999, { add: ['\\Seen'] }),
      (err) => err.code === CODES.MESSAGE_NOT_FOUND,
    );
  });
});

test('search 按主题、发件人、只看未读过滤，并拒绝空条件', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    assert.deepEqual(await mailbox.search({ subject: 'Weekly' }), { uids: [205] });
    assert.deepEqual(await mailbox.search({ from: 'wang@example.com' }), { uids: [309] });
    assert.deepEqual(await mailbox.search({ from: 'zhang@example.com' }), { uids: [101] });
    assert.deepEqual(await mailbox.search({ unseenOnly: true }), { uids: [309, 101] });
    assert.deepEqual(await mailbox.search({ unseenOnly: true, from: 'wang@example.com' }), { uids: [309] });
    assert.deepEqual(await mailbox.search({ subject: 'unread' }), { uids: [309] });
    assert.deepEqual(await mailbox.search({ since: '2024-01-03T00:00:00.000Z', unseenOnly: true }), {
      uids: [309],
    });

    await assert.rejects(mailbox.search({}), (err) => err.code === CODES.INVALID_ARGUMENT);
    await assert.rejects(mailbox.search({ unseenOnly: false }), (err) => err.code === CODES.INVALID_ARGUMENT);
    await assert.rejects(mailbox.search({ subject: '   ' }), (err) => err.code === CODES.INVALID_ARGUMENT);
    await assert.rejects(mailbox.search({ since: 'nope' }), (err) => err.code === CODES.INVALID_ARGUMENT);
  });
});

test('setFlags 添加和移除 \\Seen', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    await mailbox.connect();
    await mailbox.openFolder('INBOX');

    assert.equal((await flagsOf(mailbox, 101)).includes('\\Seen'), false);
    await mailbox.setFlags(101, { add: ['\\Seen'] });
    assert.ok((await flagsOf(mailbox, 101)).includes('\\Seen'));

    await mailbox.setFlags(101, { remove: ['\\Seen'] });
    assert.equal((await flagsOf(mailbox, 101)).includes('\\Seen'), false);

    await assert.rejects(mailbox.setFlags(101, { add: [], remove: [] }), (err) => err.code === CODES.INVALID_ARGUMENT);
  });
});

test('未 connect 直接调用方法返回 MAIL_NOT_CONNECTED', async () => {
  await withMailbox(storageWith(), async (mailbox) => {
    const calls = [
      () => mailbox.listFolders(),
      () => mailbox.openFolder('INBOX'),
      () => mailbox.listMessages(),
      () => mailbox.fetchMessage(101),
      () => mailbox.setFlags(101, { add: ['\\Seen'] }),
      () => mailbox.search({ subject: 'x' }),
    ];
    for (const call of calls) {
      await assert.rejects(call(), (err) => {
        assert.equal(err.name, 'MailError');
        assert.equal(err.code, CODES.NOT_CONNECTED);
        return true;
      });
    }
    // close() before connect is safe and repeatable.
    await mailbox.close();
    await mailbox.close();
  });
});

test('connect 超时返回 MAIL_TIMEOUT 并丢弃连接', async () => {
  // Real hoodiecrow for this case, plus a silent TCP listener that accepts and
  // never sends a greeting, so ImapFlow cannot finish the handshake.
  const { server } = await startServer();
  const sockets = new Set();
  const silent = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise((resolve, reject) => {
    silent.once('error', reject);
    silent.listen(0, '127.0.0.1', resolve);
  });
  const silentPort = silent.address().port;
  const secret = 'timeout-secret-xyz';
  const mailbox = createMailbox({
    host: '127.0.0.1',
    port: silentPort,
    secure: false,
    user: 'testuser',
    password: secret,
    connectTimeoutMs: 150,
    commandTimeoutMs: 1000,
  });

  try {
    await assert.rejects(mailbox.connect(), (err) => {
      assert.equal(err.code, CODES.TIMEOUT);
      assert.ok(!String(err.message).includes(secret));
      return true;
    });
    await assert.rejects(mailbox.listFolders(), (err) => err.code === CODES.NOT_CONNECTED);
  } finally {
    await mailbox.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => silent.close(() => resolve()));
    await stopServer(server);
  }
});
