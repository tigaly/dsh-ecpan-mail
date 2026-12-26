import test from 'node:test';
import assert from 'node:assert/strict';

import { CODES, MailError } from '../src/mail/errors.mjs';
import { MAIL_MAX_RENDER_CHARS, createMailService, createMailTools } from '../src/index.mjs';

const ACCOUNT = Object.freeze({
  version: 1,
  email: 'liuwei@cmss.chinamobile.com',
  password: 's3cret-authorization-code',
  host: 'imap.cmss.chinamobile.com',
  port: 993,
  secure: true,
  updatedAt: null,
});

const FOLDERS = Object.freeze([
  { path: 'INBOX', name: 'INBOX', delimiter: '/', flags: ['\\HasNoChildren'], selectable: true },
  { path: '&ZTZO9nux-', name: '已发送', delimiter: '/', flags: ['\\HasNoChildren'], selectable: true },
]);

const MESSAGE = Object.freeze({
  uid: 7,
  subject: 'Weekly report',
  from: [{ name: 'Alice', address: 'alice@example.com' }],
  to: [{ name: '', address: 'liuwei@cmss.chinamobile.com' }],
  cc: [],
  date: '2026-12-20T08:00:00.000Z',
  messageId: '<7@example.com>',
  inReplyTo: null,
  references: [],
  text: 'hello',
  html: '',
  attachments: [{ filename: 'report.txt', contentType: 'text/plain', size: 5, contentId: null, inline: false, index: 0 }],
  size: 1234,
});

function createStore(initial = ACCOUNT) {
  let value = initial === null ? null : structuredClone(initial);
  return {
    backend: 'memory',
    async load() {
      return value === null ? undefined : structuredClone(value);
    },
    async save(record) {
      value = structuredClone(record);
    },
    async clear() {
      value = null;
    },
    current() {
      return value;
    },
  };
}

function createMailbox(overrides = {}) {
  const calls = [];
  const mailbox = {
    calls,
    connected: 0,
    closed: 0,
    async connect() {
      calls.push({ method: 'connect' });
      mailbox.connected += 1;
      return { greeting: '* OK', capabilities: ['IMAP4rev1'] };
    },
    async listFolders() {
      calls.push({ method: 'listFolders' });
      return [...FOLDERS];
    },
    async openFolder(path, options) {
      calls.push({ method: 'openFolder', path, options });
      return { path, exists: 2, recent: 0, unseen: 1, uidValidity: 11, uidNext: 9 };
    },
    async listMessages(options) {
      calls.push({ method: 'listMessages', options });
      return { total: 1, messages: [{ uid: 7, subject: 'Weekly report' }] };
    },
    async fetchMessage(uid, options) {
      calls.push({ method: 'fetchMessage', uid, options });
      return structuredClone(MESSAGE);
    },
    async setFlags(uid, options) {
      calls.push({ method: 'setFlags', uid, options });
    },
    async search(options) {
      calls.push({ method: 'search', options });
      return { uids: [11, 9, 7, 5] };
    },
    async close() {
      calls.push({ method: 'close' });
      mailbox.closed += 1;
    },
    ...overrides,
  };
  return mailbox;
}

function makeService({ mailbox = createMailbox(), account = ACCOUNT, logger, ...rest } = {}) {
  const factoryCalls = [];
  const service = createMailService({
    mailboxFactory: async (options) => {
      factoryCalls.push(options);
      return mailbox;
    },
    store: createStore(account),
    logger,
    ...rest,
  });
  return { service, tools: createMailTools(service), mailbox, factoryCalls };
}

function toolNamed(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name);
  assert.ok(tool, `tool ${name} must exist`);
  return tool;
}

test('未配置账号时六个工具全部返回 MAIL_NOT_CONFIGURED', async () => {
  let factoryCalls = 0;
  const service = createMailService({
    mailboxFactory: async () => {
      factoryCalls += 1;
      throw new Error('the mailbox must not be built while unconfigured');
    },
    store: createStore(null),
  });
  const tools = createMailTools(service);
  assert.deepEqual(tools.map((tool) => tool.name), [
    'mail_list_folders', 'mail_list_messages', 'mail_read_message', 'mail_search', 'mail_mark_read', 'mail_send',
  ]);

  const argsByName = {
    mail_list_folders: {},
    mail_list_messages: {},
    mail_read_message: { uid: 7 },
    mail_search: { subject: 'report' },
    mail_mark_read: { uid: 7, seen: true },
    mail_send: { to: 'someone@example.com', text: 'hello' },
  };
  for (const tool of tools) {
    const value = await tool.execute(argsByName[tool.name]);
    assert.equal(value.ok, false, `${tool.name} must fail while unconfigured`);
    assert.equal(value.code, 'MAIL_NOT_CONFIGURED', `${tool.name} must report MAIL_NOT_CONFIGURED`);
    assert.equal(typeof value.reason, 'string');
    assert.notEqual(value.reason.length, 0, `${tool.name} must explain the failure`);
  }
  assert.equal(factoryCalls, 0, 'the mailbox factory must never run while unconfigured');
});

test('非法参数返回 MAIL_INVALID_ARGUMENT，且完全不碰 mailbox', async () => {
  const invalidCalls = [
    ['mail_list_messages', { limit: 0 }],
    ['mail_list_messages', { offset: -1 }],
    ['mail_list_messages', { limit: 1.5 }],
    ['mail_read_message', { uid: 'abc' }],
    ['mail_read_message', { uid: 0 }],
    ['mail_mark_read', { uid: 7, seen: 'yes' }],
    ['mail_search', { since: 'not-a-date' }],
    ['mail_list_messages', { unknownField: true }],
  ];

  for (const [name, args] of invalidCalls) {
    const { tools, mailbox, factoryCalls } = makeService();
    const value = await toolNamed(tools, name).execute(args);
    assert.equal(value.ok, false, `${name} ${JSON.stringify(args)} must fail`);
    assert.equal(value.code, 'MAIL_INVALID_ARGUMENT', `${name} ${JSON.stringify(args)} must be an invalid argument`);
    assert.equal(mailbox.calls.length, 0, `${name} ${JSON.stringify(args)} must not call the mailbox`);
    assert.equal(factoryCalls.length, 0, `${name} ${JSON.stringify(args)} must not build a mailbox`);
  }
});

test('mailbox 抛 MAIL_AUTH_FAILED 时工具返回错误码而不抛出，且不泄露授权码', async () => {
  const mailbox = createMailbox({
    async connect() {
      throw new MailError(CODES.AUTH_FAILED, 'LOGIN "liuwei@cmss.chinamobile.com" "s3cret-authorization-code" rejected');
    },
  });
  const { tools } = makeService({ mailbox });
  const value = await toolNamed(tools, 'mail_list_folders').execute({});
  assert.equal(value.ok, false);
  assert.equal(value.code, 'MAIL_AUTH_FAILED');
  assert.equal(typeof value.reason, 'string');
  // The server echoed the LOGIN command back; the reason must not carry the code.
  assert.ok(!value.reason.includes('s3cret-authorization-code'), `reason leaked the authorization code: ${value.reason}`);
  assert.match(value.reason, /\*\*\*/u);
});

test('mail_read_message 不传 markSeen 时给 mailbox 的是 false，并只以只读方式打开文件夹', async () => {
  const { tools, mailbox } = makeService();
  const value = await toolNamed(tools, 'mail_read_message').execute({ uid: 7 });
  assert.equal(value.ok, true);

  const fetchCall = mailbox.calls.find((call) => call.method === 'fetchMessage');
  assert.deepEqual(fetchCall, { method: 'fetchMessage', uid: 7, options: { markSeen: false } });
  const open = mailbox.calls.find((call) => call.method === 'openFolder');
  assert.deepEqual(open, { method: 'openFolder', path: 'INBOX', options: { readOnly: true } });
  assert.deepEqual(value.attachments.map((attachment) => attachment.filename), ['report.txt']);
});

test('mail_read_message 传 markSeen:true 时才允许改变已读状态', async () => {
  const { tools, mailbox } = makeService();
  const value = await toolNamed(tools, 'mail_read_message').execute({ uid: 7, markSeen: true, folder: 'Archive' });
  assert.equal(value.ok, true);
  assert.deepEqual(mailbox.calls.find((call) => call.method === 'fetchMessage').options, { markSeen: true });
  assert.deepEqual(mailbox.calls.find((call) => call.method === 'openFolder'), {
    method: 'openFolder', path: 'Archive', options: { readOnly: false },
  });
});

test('五个工具的成功路径把契约参数原样交给 mailbox', async () => {
  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_list_folders').execute({});
    assert.equal(value.ok, true);
    assert.equal(value.folders.length, 2);
    assert.deepEqual(value.folders[1], FOLDERS[1]);
    assert.equal(mailbox.connected, 1);
  }

  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_list_messages').execute({
      offset: 20, limit: 5, unreadOnly: true, since: '2026-12-01', before: '2026-12-31T00:00:00Z',
    });
    assert.equal(value.ok, true);
    assert.equal(value.folder, 'INBOX');
    assert.equal(value.total, 1);
    assert.equal(value.messages.length, 1);
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'listMessages').options, {
      offset: 20,
      limit: 5,
      unreadOnly: true,
      since: '2026-12-01T00:00:00.000Z',
      before: '2026-12-31T00:00:00.000Z',
    });
  }

  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_list_messages').execute({});
    assert.equal(value.ok, true);
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'listMessages').options, {
      offset: 0, limit: 20, unreadOnly: false,
    });
  }

  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_search').execute({ unseenOnly: true, from: 'alice', folder: 'INBOX' });
    assert.equal(value.ok, true);
    assert.equal(value.folder, 'INBOX');
    assert.equal(value.total, 4);
    assert.deepEqual(value.uids, [11, 9, 7, 5]);
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'search').options, {
      unseenOnly: true, from: 'alice',
    });
  }

  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_mark_read').execute({ uid: 7 });
    assert.equal(value.ok, true);
    assert.deepEqual(value, { ok: true, uid: 7, flags: ['\\Seen'] });
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'setFlags'), {
      method: 'setFlags', uid: 7, options: { add: ['\\Seen'], remove: [] },
    });
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'openFolder').options, { readOnly: false });
  }

  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_mark_read').execute({ uid: 7, seen: false });
    assert.deepEqual(value, { ok: true, uid: 7, flags: [] });
    assert.deepEqual(mailbox.calls.find((call) => call.method === 'setFlags').options, {
      add: [], remove: ['\\Seen'],
    });
  }
});

test('mail_search 没有条件时是非法输入；limit 超过 100 被夹到 100', async () => {
  {
    const { tools, mailbox } = makeService();
    const value = await toolNamed(tools, 'mail_search').execute({ folder: 'INBOX' });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'MAIL_INVALID_ARGUMENT');
    assert.equal(mailbox.calls.length, 0);
  }

  {
    const mailbox = createMailbox({
      async search() {
        mailbox.calls.push({ method: 'search' });
        return { uids: Array.from({ length: 150 }, (unused, index) => 150 - index) };
      },
    });
    const { tools } = makeService({ mailbox });
    const value = await toolNamed(tools, 'mail_search').execute({ subject: 'x', limit: 500 });
    assert.equal(value.ok, true);
    assert.equal(value.uids.length, 100);
    assert.equal(value.total, 150);
  }
});

test('工具结果对 model 呈现为文本，且错误码在文本里可见', async () => {
  const { tools } = makeService({ account: null });
  const tool = toolNamed(tools, 'mail_list_folders');
  const value = await tool.execute({});
  const content = tool.output.render({}, value);
  assert.deepEqual(content.map((block) => block.type), ['text']);
  assert.match(content[0].text, /MAIL_NOT_CONFIGURED/u);
});

test('超大结果只截断给 model 的文本，并显式标注截断', async () => {
  // A real INBOX carries messages around 15 MB; the parsed value stays complete,
  // but one tool result must not pour that into the model context unmarked.
  const huge = 'x'.repeat(400 * 1024);
  const mailbox = createMailbox({
    async fetchMessage(uid, options) {
      mailbox.calls.push({ method: 'fetchMessage', uid, options });
      return { uid, subject: 'huge', text: huge, html: '', attachments: [] };
    },
  });
  const { tools } = makeService({ mailbox });
  const tool = toolNamed(tools, 'mail_read_message');

  const value = await tool.execute({ uid: 50016222 });
  assert.equal(value.ok, true);
  assert.equal(value.message.text.length, huge.length, 'the caller still gets the whole parsed message');

  const [block] = tool.output.render({}, value);
  assert.equal(block.type, 'text');
  assert.ok(block.text.length <= MAIL_MAX_RENDER_CHARS + 400, 'the rendered text must be bounded');
  assert.match(block.text, /rendered result truncated/u);
  assert.match(block.text, /characters omitted/u);
});

test('mail_send：SMTP 服务器从邮箱域名推导，凭证复用账号记录', async () => {
  let senderOptions = null;
  const sent = [];
  const service = createMailService({
    mailboxFactory: async () => createMailbox(),
    smtpSenderFactory: (options) => {
      senderOptions = options;
      return {
        async send(message) {
          sent.push(message);
          return { messageId: '<id@cmss.chinamobile.com>', accepted: ['to@example.com'], rejected: [], response: '250 ok' };
        },
        close() {},
      };
    },
    store: createStore(ACCOUNT),
  });
  const tools = createMailTools(service);
  const send = toolNamed(tools, 'mail_send');

  const ok = await send.execute({ to: 'to@example.com', subject: 'Hi', text: 'hello' });
  assert.equal(ok.ok, true);
  assert.equal(ok.messageId, '<id@cmss.chinamobile.com>');
  assert.deepEqual(ok.accepted, ['to@example.com']);
  assert.equal(senderOptions.host, 'smtp.cmss.chinamobile.com', 'SMTP host must be derived from the address domain');
  assert.equal(senderOptions.port, 465);
  assert.equal(senderOptions.secure, true);
  assert.equal(senderOptions.user, ACCOUNT.email);
  assert.equal(senderOptions.password, ACCOUNT.password, 'the saved authorization code is reused');
  assert.deepEqual(sent[0].to, ['to@example.com']);
  assert.equal(sent[0].subject, 'Hi');
  assert.equal(sent[0].text, 'hello');
});

test('mail_send：参数校验与错误映射', async () => {
  let sendCalled = 0;
  const service = createMailService({
    mailboxFactory: async () => createMailbox(),
    smtpSenderFactory: () => ({
      async send() {
        sendCalled += 1;
        throw new MailError('MAIL_AUTH_FAILED', 'auth failed');
      },
      close() {},
    }),
    store: createStore(ACCOUNT),
  });
  const send = toolNamed(createMailTools(service), 'mail_send');

  for (const [args, label] of [
    [{}, 'missing to'],
    [{ to: 'not-an-address', text: 'hi' }, 'invalid to'],
    [{ to: 'to@example.com' }, 'neither text nor html'],
    [{ to: ['a@b.c', 'bad'], text: 'hi' }, 'invalid among several recipients'],
    [{ to: 'to@example.com', text: 'hi', bogus: 1 }, 'unknown field'],
    [{ to: 'to@example.com', text: '' }, 'empty text'],
  ]) {
    const value = await send.execute(args);
    assert.equal(value.ok, false, `${label}: must fail`);
    assert.equal(value.code, 'MAIL_INVALID_ARGUMENT', `${label}: must be MAIL_INVALID_ARGUMENT`);
  }
  assert.equal(sendCalled, 0, 'invalid arguments must not reach the SMTP transport');

  const authFail = await send.execute({ to: 'to@example.com', text: 'hello' });
  assert.equal(authFail.ok, false);
  assert.equal(authFail.code, 'MAIL_AUTH_FAILED', 'SMTP auth failure maps onto the stable code');
  assert.equal(sendCalled, 1);
});
