import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  MAIL_REMOTE_METHODS,
  MAIL_TOOL_NAMES,
  apply,
  createMailAccountStore,
  createMailService,
  maskMailAddress,
  publicMailConfig,
} from '../src/index.mjs';
import { configPatchOf, formOf, portForSecure, smtpPortForSecure } from '../src/client/form.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const ACCOUNT = Object.freeze({
  version: 1,
  email: 'liuwei@cmss.chinamobile.com',
  password: 's3cret-authorization-code',
  host: 'imap.cmss.chinamobile.com',
  port: 993,
  secure: true,
  updatedAt: null,
});

/* ------------------------------------------------------------------ fakes */

function createStore(initial = null) {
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

function createMailbox() {
  const calls = [];
  const mailbox = {
    calls,
    closed: 0,
    async connect() {
      calls.push({ method: 'connect' });
      return { greeting: '* OK', capabilities: ['IMAP4rev1'] };
    },
    async listFolders() {
      calls.push({ method: 'listFolders' });
      return [];
    },
    async openFolder(path) {
      calls.push({ method: 'openFolder', path });
      return { path, exists: 0, recent: 0, unseen: 0, uidValidity: 1, uidNext: 1 };
    },
    async listMessages(options) {
      calls.push({ method: 'listMessages', options });
      return { total: 0, messages: [] };
    },
    async fetchMessage(uid, options) {
      calls.push({ method: 'fetchMessage', uid, options });
      return { uid, attachments: [] };
    },
    async setFlags(uid, options) {
      calls.push({ method: 'setFlags', uid, options });
    },
    async search(options) {
      calls.push({ method: 'search', options });
      return { uids: [] };
    },
    async close() {
      calls.push({ method: 'close' });
      mailbox.closed += 1;
    },
  };
  return mailbox;
}

function fakeTimers() {
  const scheduled = new Map();
  let next = 1;
  return {
    scheduled,
    setTimer(callback, delay) {
      const id = next;
      next += 1;
      scheduled.set(id, { callback, delay });
      return id;
    },
    clearTimer(id) {
      scheduled.delete(id);
    },
    fireAll() {
      const entries = [...scheduled.values()];
      scheduled.clear();
      for (const entry of entries) entry.callback();
    },
    get size() {
      return scheduled.size;
    },
  };
}

function fakeStorageDomain() {
  const opened = new Map();
  return {
    opened,
    async open(spec) {
      const rows = opened.get(spec.name) ?? new Map();
      opened.set(spec.name, rows);
      return {
        async close() {},
        table(name) {
          if (spec.tables[name] === undefined) throw new Error(`unexpected table ${name}`);
          return {
            get: (key) => rows.get(key),
            entries: () => rows.entries(),
            async put(key, value) {
              rows.set(key, structuredClone(value));
            },
            async delete(key) {
              return rows.delete(key);
            },
          };
        },
      };
    },
    rowsFor(name) {
      return opened.get(name);
    },
  };
}

function fakeContext({ storageDomain, tools } = {}) {
  const provided = new Map();
  const disposers = [];
  const ctx = {
    provided,
    disposers,
    warnings: [],
    logger: { warn: (...args) => ctx.warnings.push(args) },
    effect(factory) {
      const dispose = factory();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => {};
    },
    provide(name, value) {
      provided.set(name, value);
    },
    get(name) {
      if (name === 'storageDomain') return storageDomain;
      if (name === 'tools') return tools;
      return undefined;
    },
    async inject(names, callback) {
      await callback(ctx);
    },
  };
  return ctx;
}

function fakeToolRegistry() {
  const registrations = [];
  return {
    registrations,
    register(definition) {
      registrations.push(definition);
      return () => {
        const index = registrations.indexOf(definition);
        if (index >= 0) registrations.splice(index, 1);
      };
    },
  };
}

/* ---------------------------------------------------------------- masking */

test('授权码与邮箱地址有稳定的掩码形式', () => {
  assert.equal(maskMailAddress('liuwei@cmss.chinamobile.com'), 'li***@cmss.chinamobile.com');
  assert.equal(maskMailAddress('a@example.com'), 'a***@example.com');
  assert.equal(maskMailAddress(''), '');
  assert.equal(maskMailAddress(undefined), '');
  assert.equal(publicMailConfig(null).configured, false);
  const masked = publicMailConfig(ACCOUNT);
  assert.equal(masked.email, 'li***@cmss.chinamobile.com');
  assert.equal(masked.password, '****');
  assert.equal(masked.host, 'imap.cmss.chinamobile.com');
  assert.equal(masked.port, 993);
  assert.equal(masked.secure, true);
});

test('面板表单：掩码不回填、空白字段不发送、端口与 TLS 成对换算', () => {
  // Nothing secret ever enters an input: a save therefore cannot write `****`
  // (or the masked address) back over the saved values.
  assert.deepEqual(formOf(null), { email: '', password: '', host: '', port: '', secure: true, smtpHost: '', smtpPort: '', smtpSecure: true });
  const form = formOf({
    email: 'li***@example.com',
    password: '****',
    host: 'imap.example.com',
    port: 1993,
    secure: false,
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpSecure: false,
  });
  assert.equal(form.email, '');
  assert.equal(form.password, '');
  assert.equal(form.host, 'imap.example.com');
  assert.equal(form.port, '1993');
  assert.equal(form.secure, false);
  assert.equal(form.smtpHost, 'smtp.example.com');
  assert.equal(form.smtpPort, '587');
  assert.equal(form.smtpSecure, false);
  assert.equal(
    JSON.stringify(configPatchOf(form)),
    '{"secure":false,"smtpSecure":false,"host":"imap.example.com","port":1993,"smtpHost":"smtp.example.com","smtpPort":587}',
    'an untouched address and code must be omitted, never sent as a mask',
  );

  // Blank / unusable values fall back to the Host's keep-or-derive behaviour.
  assert.equal(JSON.stringify(configPatchOf({ email: '', password: '', host: '', port: '', secure: true, smtpSecure: true })), '{"secure":true,"smtpSecure":true}');
  for (const port of ['abc', '0', '65536', '-1', '  ']) {
    assert.equal(JSON.stringify(configPatchOf({ host: '', port, secure: true, smtpSecure: true })), '{"secure":true,"smtpSecure":true}', `port ${JSON.stringify(port)} must be omitted`);
  }
  // The SMTP port must obey the same rule and be omitted when unusable.
  assert.equal(
    JSON.stringify(configPatchOf({ host: '', smtpHost: ' smtp.example.com ', smtpPort: '587', smtpSecure: false })),
    '{"secure":false,"smtpSecure":false,"smtpHost":"smtp.example.com","smtpPort":587}',
  );
  for (const smtpPort of ['abc', '0', '65536', '-1', '  ']) {
    assert.equal(
      JSON.stringify(configPatchOf({ host: '', smtpSecure: true, smtpPort })),
      '{"secure":false,"smtpSecure":true}',
      `smtpPort ${JSON.stringify(smtpPort)} must be omitted`,
    );
  }

  // Typed values are sent: text fields trimmed, the authorization code verbatim.
  assert.equal(
    JSON.stringify(configPatchOf({
      email: ' zhangsan@example.com ', password: ' code with space ', host: ' imap.example.com ', port: '1993', secure: false, smtpSecure: true,
    })),
    JSON.stringify({ secure: false, smtpSecure: true, email: 'zhangsan@example.com', password: ' code with space ', host: 'imap.example.com', port: 1993 }),
  );

  // The TLS switch moves a conventional port with it and leaves custom ones alone.
  assert.equal(portForSecure('993', false), '143');
  assert.equal(portForSecure('143', true), '993');
  assert.equal(portForSecure('1993', false), '1993');
  assert.equal(portForSecure('', true), '');

  // Same rule for SMTP: 465 <-> 587 only for the conventional pair.
  assert.equal(smtpPortForSecure('465', false), '587');
  assert.equal(smtpPortForSecure('587', true), '465');
  assert.equal(smtpPortForSecure('2525', false), '2525');
  assert.equal(smtpPortForSecure('', true), '');
});

/* ------------------------------------------------------------------ apply */

test('apply 把账号写进 storageDomain，任何对外视图只有掩码，明文授权码不出现', async () => {
  const storage = fakeStorageDomain();
  const registry = fakeToolRegistry();
  const ctx = fakeContext({ storageDomain: storage, tools: registry });
  await apply(ctx);

  const service = ctx.provided.get('ecpanMail');
  assert.ok(service, 'apply must provide ctx.ecpanMail');
  assert.equal(typeof service.saveConfig, 'function');

  const saved = await service.saveConfig({
    email: 'liuwei@cmss.chinamobile.com',
    password: 's3cret-authorization-code',
  });
  assert.equal(saved.email, 'li***@cmss.chinamobile.com');
  assert.equal(saved.password, '****');
  assert.equal(saved.host, 'imap.cmss.chinamobile.com', 'the host is derived from the mail domain');
  assert.equal(saved.port, 993);
  assert.equal(saved.secure, true);

  const views = [saved, await service.getConfig(), await service.status()];
  for (const view of views) {
    const text = JSON.stringify(view);
    assert.ok(!text.includes('s3cret-authorization-code'), `a configuration view leaked the authorization code: ${text}`);
    assert.ok(!text.includes('liuwei@cmss.chinamobile.com'), `a configuration view leaked the full address: ${text}`);
  }
  assert.equal((await service.status()).account.password, '****');

  // Saved, not merely cached: the plaintext lives in the storage row and nowhere else.
  const rows = storage.rowsFor('ecpan_mail');
  assert.ok(rows, 'the account must be written to the ecpan_mail domain');
  const row = rows.get('account');
  assert.equal(row.password, 's3cret-authorization-code');
  assert.equal(row.email, 'liuwei@cmss.chinamobile.com');

  // A later patch that omits the authorization code keeps it.
  const updated = await service.saveConfig({ host: 'imap.example.com' });
  assert.equal(updated.email, 'li***@cmss.chinamobile.com');
  assert.equal(updated.host, 'imap.example.com');
  assert.equal(rows.get('account').password, 's3cret-authorization-code');

  // Removing the configuration clears the row and the masked view.
  const cleared = await service.clearConfig();
  assert.equal(cleared.configured, false);
  assert.equal(rows.has('account'), false);

  for (const dispose of ctx.disposers.reverse()) dispose();
});

test('没有 storageDomain 时插件仍装载，并在内存里保存账号', async () => {
  const ctx = fakeContext({ tools: fakeToolRegistry() });
  await apply(ctx);
  const service = ctx.provided.get('ecpanMail');
  assert.ok(service);
  await service.saveConfig({ email: 'a@example.com', password: 'code' });
  const config = await service.getConfig();
  assert.equal(config.configured, true);
  assert.equal(config.email, 'a***@example.com');
  assert.equal(config.password, '****');
});

test('六个工具只注册一次，dispose 后全部撤销', async () => {
  const registry = fakeToolRegistry();
  const ctx = fakeContext({ tools: registry });
  await apply(ctx);
  assert.deepEqual(registry.registrations.map((definition) => definition.name), [...MAIL_TOOL_NAMES]);
  for (const definition of registry.registrations) {
    assert.equal(typeof definition.execute, 'function');
    assert.equal(typeof definition.output?.render, 'function');
    assert.equal(definition.parameters?.type, 'object');
  }
  for (const dispose of ctx.disposers.reverse()) dispose();
  assert.deepEqual(registry.registrations, []);
});

test('连接最多一条：并发命令串行执行，连接被复用', async () => {
  const mailbox = createMailbox();
  let inFlight = 0;
  let maxInFlight = 0;
  mailbox.listFolders = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((done) => setTimeout(done, 5));
    inFlight -= 1;
    return [];
  };
  let factoryCalls = 0;
  const service = createMailService({
    mailboxFactory: async () => {
      factoryCalls += 1;
      return mailbox;
    },
    store: createStore(ACCOUNT),
  });

  const results = await Promise.all([service.listFolders(), service.listFolders(), service.listFolders()]);
  assert.equal(results.length, 3);
  assert.equal(maxInFlight, 1, 'commands must not overlap on the single connection');
  assert.equal(factoryCalls, 1, 'the connection must be reused');
  assert.equal(mailbox.calls.filter((call) => call.method === 'connect').length, 1);
  await service.close();
});

test('建连时给出足够的命令超时，且连接超时单独更短', async () => {
  // A real 15.9 MiB message took ~17 s to read on the target server, which
  // leaves almost no headroom under the mailbox layer's own 30 s default: a
  // slightly larger message would surface as MAIL_TIMEOUT mid-download instead
  // of a truncated result. The service must therefore pass a wider budget.
  let received = null;
  const service = createMailService({
    mailboxFactory: async (options) => {
      received = options;
      return createMailbox();
    },
    store: createStore(ACCOUNT),
  });

  await service.listFolders();

  assert.ok(received, 'the factory must receive options');
  assert.ok(
    received.commandTimeoutMs >= 60_000,
    `commandTimeoutMs must cover large-message reads (got ${received.commandTimeoutMs})`,
  );
  assert.ok(
    received.commandTimeoutMs > received.connectTimeoutMs,
    'a message transfer may take longer than a handshake',
  );

  await service.close();
});

test('空闲 60 秒后断开，下一条命令重新建连', async () => {
  const timers = fakeTimers();
  const mailboxes = [];
  let factoryCalls = 0;
  const service = createMailService({
    mailboxFactory: async () => {
      factoryCalls += 1;
      const mailbox = createMailbox();
      mailboxes.push(mailbox);
      return mailbox;
    },
    store: createStore(ACCOUNT),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    idleTimeoutMs: 60_000,
  });

  await service.listFolders();
  assert.equal(factoryCalls, 1);
  assert.equal(service.connectionState, 'connected');
  assert.equal(timers.size, 1, 'one idle timer must be armed');
  const [timer] = [...timers.scheduled.values()];
  assert.equal(timer.delay, 60_000, 'the idle window is the contracted 60 s');

  timers.fireAll();
  await service.listFolders();
  assert.equal(mailboxes[0].closed, 1, 'the idle connection must be closed');
  assert.equal(factoryCalls, 2, 'the next command must open a new connection');
  assert.equal(mailboxes[1].closed, 0);

  await service.close();
  assert.equal(mailboxes[1].closed, 1);
  assert.equal(timers.size, 0, 'closing the service leaves no timer behind');
});

test('空闲计时器在每条命令之后重新起算', async () => {
  const timers = fakeTimers();
  const service = createMailService({
    mailboxFactory: async () => createMailbox(),
    store: createStore(ACCOUNT),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  await service.listFolders();
  const firstTimerId = [...timers.scheduled.keys()][0];
  await service.listFolders();
  const remaining = [...timers.scheduled.keys()];
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0], firstTimerId, 'the previous idle timer must be cancelled and replaced');
  await service.close();
  assert.equal(timers.size, 0);
});

test('正在执行的命令不会被上一条命令留下的空闲计时器打断', async () => {
  const timers = fakeTimers();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const mailbox = createMailbox();
  let firstCall = true;
  mailbox.listFolders = async () => {
    mailbox.calls.push({ method: 'listFolders' });
    if (!firstCall) await gate;
    firstCall = false;
    return [];
  };
  const service = createMailService({
    mailboxFactory: async () => mailbox,
    store: createStore(ACCOUNT),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  await service.listFolders();
  assert.equal(timers.size, 1, 'the finished command arms the idle timer');

  const running = service.listFolders();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timers.size, 0, 'starting a command cancels the idle timer first');
  timers.fireAll();
  release();
  await running;
  assert.equal(mailbox.closed, 0, 'the connection must survive a command that outlived the idle window');
  await service.close();
});

/* ----------------------------------------------------------------- client */

const REACT_STUB = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: 'Fragment',
  useCallback: (fn) => fn,
  useEffect: () => {},
  useId: () => 'id',
  useMemo: (factory) => factory(),
  useRef: (initial) => ({ current: initial }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
};
const ZOD_STUB = new Proxy(function zodStub() {}, {
  get: () => ZOD_STUB,
  apply: () => ZOD_STUB,
});

async function loadClientArtifact() {
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { cwd: root, stdio: 'pipe' });
  const source = await readFile(join(root, 'lib', 'client.js'), 'utf8');
  const loaded = [];
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load: (module) => loaded.push(module) } },
    console,
  }, { filename: 'lib/client.js' });
  assert.equal(loaded.length, 1);
  return {
    source,
    id: loaded[0].id,
    module: loaded[0].factory((specifier) => {
      if (specifier === 'react') return REACT_STUB;
      if (specifier === 'zod') return { z: ZOD_STUB };
      throw new Error(`unexpected module ${specifier}`);
    }),
  };
}

/** Build a ctx with a recording slot registry so the tests can inspect the registration. */
function nativeConfigCtx({ registrations = [], injections = [], warnings = [], remoteApi = { get: async () => ({ ok: true, value: {} }) } } = {}) {
  const slots = {
    inject(name, factory) { factory(); return () => {}; },
    register(options, component) { registrations.push({ options, component }); return () => {}; },
  };
  const ctx = {
    warnings,
    logger: { warn: (...args) => warnings.push(args) },
    locale: { register(namespace, dictionaries) { ctx.dictionary = { namespace, dictionaries }; return () => {}; } },
    effect(factory) { factory(); return () => {}; },
    remote: {
      async $mount(info) {
        ctx.mountedInfo = info;
        ctx.remote.ecpanMail = remoteApi;
        return () => {};
      },
    },
    slots,
    async inject(names, callback) {
      injections.push(names);
      const scoped = Object.create(ctx);
      scoped.get = (name) => (name === 'remote.ecpanMail' ? remoteApi : undefined);
      await callback(scoped);
    },
  };
  return ctx;
}

test('配置面板注册在本包详情页原生配置位 plugins.bundle.config（key=包名），不占左侧导航', async () => {
  const { source, id, module } = await loadClientArtifact();
  assert.equal(id, '@tigaly/dsh-ecpan-mail');
  assert.deepEqual([...module.inject], ['remote', 'slots', 'locale']);
  assert.ok(source.includes('plugins.bundle.config'), 'the panel must register on the bundle config slot');
  assert.ok(!source.includes('sidebar.panellist'), 'mail must not occupy the left navigation');
  assert.ok(!source.includes('ecpan-cloud.'), 'mail must not depend on a Cloud Space sub-slot');
  assert.equal(module.MAIL_CONFIG_SLOT, 'plugins.bundle.config');
  assert.equal(module.MAIL_CONFIG_KEY, '@tigaly/dsh-ecpan-mail', 'the keyed slot key must be the package name');
  // The Client Remote must mirror the Host methods, or a panel call would reach
  // a method the Gateway never resolves.
  assert.equal(
    JSON.stringify(Object.keys(module.MAIL_REMOTE.methods).sort()),
    JSON.stringify(MAIL_REMOTE_METHODS.map((method) => `ecpanMail/${method}`).sort()),
  );

  const registrations = [];
  const injections = [];
  const remoteApi = { get: async () => ({ ok: true, value: {} }) };
  const ctx = nativeConfigCtx({ registrations, injections, remoteApi });
  await module.apply(ctx);

  assert.equal(ctx.dictionary.namespace, 'ecpanMail');
  assert.deepEqual(ctx.dictionary.dictionaries.en && ctx.dictionary.dictionaries.zh ? ['en', 'zh'] : [], ['en', 'zh']);
  // The artifact runs in its own VM realm, so compare plain JSON instead of
  // prototypes: arrays created there have a different Array.prototype.
  assert.equal(JSON.stringify(injections), JSON.stringify([['remote.ecpanMail', 'slots']]));
  assert.equal(registrations.length, 1, 'exactly one panel must register');
  const registration = registrations[0];
  assert.equal(registration.options.name, 'plugins.bundle.config');
  assert.equal(registration.options.key, '@tigaly/dsh-ecpan-mail');
  assert.equal(registration.options.locale, 'ecpanMail');
  assert.equal(registration.options.inject().mounted, true);
  assert.equal(registration.options.inject().remote.ecpanMail, remoteApi);

  // The panel renders bilingual copy and never reads ctx.remote itself.
  const element = registration.component({ ...registration.options.inject(), locale: 'zh', view: 'page' });
  const text = JSON.stringify(element);
  assert.match(text, /邮箱/u);
  assert.match(text, /已配置|未配置/u);
  assert.doesNotMatch(text, /Host 未暴露邮箱 Remote/u);
  assert.equal(
    registration.component({ ...registration.options.inject(), locale: 'zh', view: 'summary' }),
    null,
    'the bundle config slot renders `page` only; a summary request must not duplicate the form',
  );
  const panelSource = await readFile(join(root, 'src', 'client', 'panel.mjs'), 'utf8');
  assert.ok(!panelSource.includes('ctx.remote'), 'the panel must receive the Remote through slot inject, not read ctx');
});

test('Remote 挂载失败时原生配置面板仍注册，降级为"Host 未暴露邮箱 Remote"', async () => {
  const { module } = await loadClientArtifact();
  const registrations = [];
  const warnings = [];
  const ctx = {
    logger: { warn: (...args) => warnings.push(args) },
    locale: { register: () => () => {} },
    effect(factory) { factory(); return () => {}; },
    remote: { async $mount() { throw new Error('no gateway'); } },
    slots: {
      inject(name, factory) {
        assert.equal(name, 'plugins.bundle.config');
        factory();
        return () => {};
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
    async inject() {
      throw new Error('must not inject the nested namespace when the mount failed');
    },
  };
  await assert.doesNotReject(() => module.apply(ctx));
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].options.name, 'plugins.bundle.config');
  assert.equal(registrations[0].options.key, '@tigaly/dsh-ecpan-mail');
  assert.equal(registrations[0].options.inject().mounted, false);
  assert.equal(JSON.stringify(registrations[0].options.inject().remote), '{}');
  assert.equal(warnings.length, 1);
  const element = registrations[0].component({ ...registrations[0].options.inject(), locale: 'zh' });
  assert.match(JSON.stringify(element), /Host 未暴露邮箱 Remote/u);
});

test('SMTP 配置：缺省按域名推导，显式值生效，sendMessage 用配置值', async () => {
  let options = null;
  let row = null;
  const store = {
    async load() { return row; },
    async save(record) { row = record; },
    async clear() { row = null; },
  };
  const service = createMailService({
    mailboxFactory: async () => createMailbox(),
    smtpSenderFactory: (o) => {
      options = o;
      return { async send() { return { messageId: 'x', accepted: ['t@e.com'], rejected: [], response: '250' }; }, close() {} };
    },
    store,
  });

  // 首次保存：没给 SMTP → 按域名推导
  const first = await service.saveConfig({ email: 'alice@example.com', password: 'code' });
  assert.equal(first.smtpHost, 'smtp.example.com');
  assert.equal(first.smtpPort, 465);
  assert.equal(first.smtpSecure, true);
  assert.equal(row.smtpHost, 'smtp.example.com');

  // 显式配置 SMTP 服务器 / 端口 / TLS
  const second = await service.saveConfig({ smtpHost: 'relay.example.org', smtpPort: 587, smtpSecure: false });
  assert.equal(second.smtpHost, 'relay.example.org');
  assert.equal(second.smtpPort, 587);
  assert.equal(second.smtpSecure, false);

  // sendMessage 用保存的 SMTP 配置
  await service.sendMessage({ to: 'x@y.com', text: 'hi' });
  assert.equal(options.host, 'relay.example.org');
  assert.equal(options.port, 587);
  assert.equal(options.secure, false);
  assert.equal(options.user, 'alice@example.com');

  // 换邮箱地址 → SMTP 服务器跟着重新推导
  const third = await service.saveConfig({ email: 'bob@other.org' });
  assert.equal(third.smtpHost, 'smtp.other.org');
  assert.equal(third.smtpPort, 587, 'the inherited TLS switch still decides the port');

  await service.close();
});

test('旧记录（无 smtp 字段）向后兼容：host 空串、端口 465、TLS 开，发送时回退推导', async () => {
  const { parseMailAccountRecord } = await import('../src/index.mjs');
  const old = parseMailAccountRecord({ version: 1, email: 'a@example.com', password: 'c', host: 'imap.example.com', port: 993, secure: true, updatedAt: null });
  assert.equal(old.smtpHost, '');
  assert.equal(old.smtpPort, 465);
  assert.equal(old.smtpSecure, true);

  let options = null;
  const service = createMailService({
    mailboxFactory: async () => createMailbox(),
    smtpSenderFactory: (o) => {
      options = o;
      return { async send() { return { messageId: 'x', accepted: ['t@e.com'], rejected: [], response: '250' }; }, close() {} };
    },
    store: { async load() { return old; }, async save() {}, async clear() {} },
  });
  await service.sendMessage({ to: 'x@y.com', text: 'hi' });
  assert.equal(options.host, 'smtp.example.com', 'empty smtpHost falls back to smtp.<domain>');
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  await service.close();
});

test('回归：旧记录（无 smtp*）经真实 store 保存仍成功', async () => {
  const storage = fakeStorageDomain();
  const opened = await storage.open({ name: 'ecpan_mail', tables: { account: {} } });
  await opened.table('account').put('account', {
    version: 1, email: 'old@example.com', password: 'old-code',
    host: 'imap.example.com', port: 993, secure: true, updatedAt: null,
  });

  // The real store validates through parseMailAccountRecord on save; the fake
  // store used by other tests does not, which is how this bug slipped through.
  const store = createMailAccountStore({ storageDomain: storage });
  const service = createMailService({ mailboxFactory: async () => createMailbox(), store });

  const before = await service.getConfig();
  assert.equal(before.configured, true);
  assert.equal(before.smtpHost, '', 'a legacy record reads its smtpHost as empty');

  // Change only the authorization code: this must not fail on the empty smtpHost.
  const saved = await service.saveConfig({ password: 'new-code' });
  assert.equal(saved.smtpHost, 'smtp.example.com', 'empty smtpHost must re-derive on save');
  assert.equal(saved.smtpPort, 465);
  assert.equal(saved.smtpSecure, true);

  // Turning TLS off without naming a server must also work.
  const second = await service.saveConfig({ smtpSecure: false, smtpPort: 587 });
  assert.equal(second.smtpSecure, false);
  assert.equal(second.smtpPort, 587);

  const row = storage.rowsFor('ecpan_mail').get('account');
  assert.equal(row.smtpHost, 'smtp.example.com');
  assert.equal(row.password, 'new-code');

  await service.close();
});
