window.__ModuleLoader__.load({
  id: "@tigaly/dsh-ecpan-mail",
  factory(require) {
    const __modules = Object.create(null);
    const __cache = Object.create(null);
    function __require(specifier) {
      const factory = __modules[specifier];
      if (factory === undefined) return require(specifier);
      const cached = __cache[specifier];
      if (cached !== undefined) return cached.exports;
      const module = { exports: {} };
      __cache[specifier] = module;
      factory(module, __require);
      return module.exports;
    }
    __modules["index.mjs"] = function (module, __require) {
/**
 * Client half of the mailbox plugin.
 *
 * Registers one configuration panel on this bundle's own page in the Plugins
 * page, through the plugin manager's keyed `plugins.bundle.config` slot (keyed
 * by the bundle's package name). Mail is an independent capability: it speaks
 * IMAP to the mail server with its own credentials and does not read the Cloud
 * Space trio, so it must not parasitise a Cloud Space page sub-slot — installing
 * this plugin alone has to be enough to configure it.
 *
 * The panel talks to the Host through the mounted `remote.ecpanMail` namespace.
 * Per Cordis, a panel must be mounted from a Context that actually authorised
 * that nested service — reading `ctx.remote.ecpanMail` inside the component's
 * render is rejected by Cordis and then swallowed by the Slot, which shows an
 * empty panel instead of an error.
 */

const { MailConfigPanel } = __require("panel.mjs");
const { NS, en, zh } = __require("locales.mjs");
const { MAIL_REMOTE, MAIL_REMOTE_PACKAGE } = __require("remote-contribution.mjs");
const { registerMailPage } = __require("mail-page.mjs");

const inject = ['remote', 'slots', 'locale'];
const BUNDLE = MAIL_REMOTE_PACKAGE;

function panelProps(remote, mounted) {
  return () => ({ remote, mounted });
}

function registerPanel(scope, remote, mounted) {
  // The mailbox lives in the main area, opened from the left navigation —
  // the same shape the Cloud Space page uses. It is no longer registered on
  // `plugins.bundle.config` (the plugin detail page): settings belong next to
  // 机器人 / 云空间 / 灵畿 in the sidebar, not buried inside a plugin page.
  scope.effect(() => registerMailPage(scope, { remote, mounted }), 'ecpan-mail-ui: page');
}

/**
 * Panel entry.
 *
 * `ctx.remote.$mount(MAIL_REMOTE)` is the official mount path for a generated
 * Remote contribution. A failed mount must not take the panel down: it renders
 * "the Host does not expose the Remote" instead of white-screening.
 */
async function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'ecpan-mail-ui: dictionaries');

  try {
    const dispose = await ctx.remote.$mount(MAIL_REMOTE);
    ctx.effect(() => dispose, 'ecpan-mail-ui: remote');
    let registered = false;
    // $mount creates the nested service remote.ecpanMail, while this Context
    // only declares `remote`. Read it from a Context that injects the nested
    // name; a direct ctx.remote read here would be rejected by Cordis.
    await ctx.inject(['remote.ecpanMail', 'slots'], (scoped) => {
      const mailbox = scoped.get('remote.ecpanMail');
      if (mailbox === null || typeof mailbox !== 'object') return;
      registerPanel(scoped, { ecpanMail: mailbox }, true);
      registered = true;
    });
    if (registered) return;
  } catch (error) {
    ctx.logger?.warn?.('[ecpan-mail] the mail Remote could not be mounted; the panel shows a notice', error);
  }

  registerPanel(ctx, {}, false);
}


const { translator } = __require("locales.mjs");
const { MAIL_REMOTE_NAMESPACE } = __require("remote-contribution.mjs");
const { createMailPage, MAIL_PAGE_ID, MAIL_PAGE_ORDER } = __require("mail-page.mjs");

      module.exports = { MailConfigPanel, NS, en, zh, translator, MAIL_REMOTE, MAIL_REMOTE_NAMESPACE, MAIL_REMOTE_PACKAGE, registerMailPage, createMailPage, MAIL_PAGE_ID, MAIL_PAGE_ORDER, inject, BUNDLE, apply };
    };
    __modules["mail-page.mjs"] = function (module, __require) {
/**
 * The mailbox page and its sidebar entry.
 *
 * Mail lives in the main area, opened from the left navigation — the same
 * shape the Cloud Space page uses — so its settings are not buried inside the
 * plugin detail page. Registration is done from inside `ctx.inject(['layout'])`
 * because `main` and `sidebar.panellist` are declared by the layout plugin,
 * not by this one.
 */

const { createElement: h } = __require("react");
const { MailConfigPanel } = __require("panel.mjs");
const { NS, translator } = __require("locales.mjs");

/** The one id both halves of the navigation entry carry: the sidebar row opens the page whose key equals it. */
const MAIL_PAGE_ID = 'ecpan-mail';
/** Right after the Cloud Space page in the sidebar. */
const MAIL_PAGE_ORDER = 13;

/**
 * Resolve `t` for this context.
 *
 * A Cordis service proxy rejects an undeclared property by throwing, and this
 * module may be handed a context that does not declare `locale`; the dictionaries
 * must still come back rather than throwing at registration time. `locale.bind`
 * keeps the row label and the page following a language switch at render time.
 */
function translateFor(ctx) {
  let locale;
  try { locale = ctx && typeof ctx === 'object' ? ctx.locale : undefined; } catch { locale = undefined; }
  if (locale && typeof locale.bind === 'function') return locale.bind(NS);
  return translator('zh');
}

function MailSidebarIcon({ size = 16 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.25,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: false,
  },
  h('rect', { x: 2.25, y: 3.75, width: 11.5, height: 8.5, rx: 1.5 }),
  h('path', { d: 'M2.75 4.5 8 8.5l5.25-4' }));
}

/**
 * Build the main-region page component.
 *
 * The panel keeps owning its own form styles; the page only supplies the
 * centred column and the page title so the layout matches the other main-area
 * pages (Cloud Space, Lingji).
 */
function createMailPage({ t, remote, mounted }) {
  return function MailPage(props) {
    return h('div', { className: 'ecpan-mail-page' },
      h('style', null, '.ecpan-mail-page{display:grid;gap:16px;width:100%;max-width:760px;min-width:0;margin:0 auto;padding:20px 24px 32px}'
        + '.ecpan-mail-page__heading{display:grid;gap:4px;min-width:0}'
        + '.ecpan-mail-page__title{margin:0;font-size:20px;line-height:1.35;font-weight:650}'
        + '.ecpan-mail-page__subtitle{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55}'),
      h('div', { className: 'ecpan-mail-page__heading' },
        h('h1', { className: 'ecpan-mail-page__title' }, t('title')),
        h('p', { className: 'ecpan-mail-page__subtitle' }, t('description'))),
      h(MailConfigPanel, { ...props, t, remote, mounted }));
  };
}

/**
 * Register the mailbox page on `main` and its row on `sidebar.panellist`.
 *
 * Returns a disposer that is idempotent: this plugin's disposer and the
 * fiber's own teardown may both run. Mirrors the Cloud Space page's release
 * order — rows first, then the fiber that owns the same stops.
 */
function registerMailPage(ctx, options = {}) {
  if (!ctx || typeof ctx !== 'object' || typeof ctx.inject !== 'function') {
    throw new TypeError('registerMailPage needs a Client ctx with inject()');
  }
  const { remote, mounted = true } = options ?? {};
  const t = translateFor(ctx);
  const MailPage = createMailPage({ t, remote, mounted });

  let disposed = false;
  let release;
  const fiber = ctx.inject(['layout'], (pageCtx) => {
    if (disposed) return undefined;
    if (!pageCtx?.slots || typeof pageCtx.slots.inject !== 'function' || typeof pageCtx.slots.register !== 'function') {
      throw new TypeError('registerMailPage needs the layout context slots');
    }

    const stopMain = pageCtx.slots.inject('main', () => pageCtx.slots.register({
      name: 'main',
      key: MAIL_PAGE_ID,
      locale: NS,
    }, MailPage));

    const stopSidebar = pageCtx.slots.inject('sidebar.panellist', () => pageCtx.slots.register({
      name: 'sidebar.panellist',
      id: MAIL_PAGE_ID,
      order: MAIL_PAGE_ORDER,
      label: () => t('title'),
      locale: NS,
    }, MailSidebarIcon));

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      let failure;
      try { stopSidebar?.(); } catch (error) { failure = error; }
      try { stopMain?.(); } catch (error) { if (failure === undefined) failure = error; }
      release = undefined;
      if (failure !== undefined) throw failure;
    };
    release = stop;
    return stop;
  });

  return function disposeMailPage() {
    if (disposed) return;
    disposed = true;
    const stop = release;
    release = undefined;
    if (typeof stop === 'function') stop();
    if (fiber && typeof fiber.dispose === 'function') {
      try {
        void Promise.resolve(fiber.dispose()).catch(() => {});
      } catch { /* rows released above */ }
    }
  };
}

      module.exports = { MAIL_PAGE_ID, MAIL_PAGE_ORDER, createMailPage, registerMailPage };
    };
    __modules["locales.mjs"] = function (module, __require) {
/**
 * Panel copy (zh/en) for the mailbox configuration form.
 *
 * Every string the panel renders comes from here; the Host never sends display
 * text. The namespace doubles as the slot's `locale` option so `t` is already
 * bound when the slot mounts the component.
 */

const NS = 'ecpanMail';

const en = Object.freeze({
  title: 'Mailbox',
  description: 'Read folders, messages and attachments from a mailbox over IMAP. The authorization code is stored on the Host and is never shown again.',
  configured: 'Configured',
  notConfigured: 'Not configured',
  statusLine: 'Storage: {backend} · connection: {connection}',
  backendMemory: 'memory only (the storage domain is unavailable, so this configuration is lost on restart)',
  backendStorage: 'persisted',
  connectionIdle: 'idle',
  connectionConnected: 'connected',
  emailLabel: 'Mail address',
  emailPlaceholder: 'name@example.com',
  emailKept: 'Saved: {value}. Leave blank to keep it.',
  passwordLabel: 'Authorization code',
  passwordPlaceholder: 'Enter the IMAP authorization code',
  passwordKept: 'Saved as ****. Leave blank to keep it.',
  passwordHint: 'The code is stored on the Host and masked here; it is never sent back to this page.',
  hostLabel: 'IMAP server',
  hostHint: 'Defaults to imap.<mail domain> when left blank.',
  portLabel: 'Port',
  secureLabel: 'Implicit TLS (993). Turn off for a plain connection with STARTTLS.',
  smtpHostLabel: 'SMTP server',
  smtpHostHint: 'Defaults to smtp.<mail domain> when left blank.',
  smtpPortLabel: 'SMTP port',
  smtpSecureLabel: 'Implicit TLS (465). Turn off for a plain connection with STARTTLS.',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Mailbox settings saved.',
  clear: 'Remove configuration',
  clearing: 'Removing…',
  cleared: 'Mailbox configuration removed.',
  test: 'Test connection',
  testing: 'Testing…',
  testOk: '{count} folder(s) visible.',
  loading: 'Reading the saved mailbox settings…',
  remoteMissingTitle: 'The Host does not expose the mailbox Remote.',
  remoteMissingBody: 'This panel needs ctx.ecpanMail and the Typert Gateway. The mail tools still work for a configured mailbox, but this page cannot read or change the settings. Check that @tigaly/dsh-ecpan-mail is active.',
  errorInvalid: 'The Host rejected a value. Check the mail address, port and authorization code.',
  errorAuth: 'The mailbox rejected the address or the authorization code.',
  errorNotConfigured: 'No mailbox is configured yet.',
  errorConnect: 'The IMAP server could not be reached. Check the server name and port.',
  errorTls: 'The TLS handshake failed. Check the TLS switch and the port.',
  errorTimeout: 'The IMAP server did not answer in time.',
  errorCommand: 'The IMAP server refused the command.',
  errorFolder: 'That folder does not exist.',
  errorMessage: 'That message no longer exists in the folder.',
  errorStorage: 'The Host could not save the configuration.',
  errorGeneric: 'The request failed. Try again.',
});

const zh = Object.freeze({
  title: '邮箱',
  description: '通过 IMAP 读取邮箱里的文件夹、邮件正文与附件。授权码保存在 Host 侧，保存后不再回显。',
  configured: '已配置',
  notConfigured: '未配置',
  statusLine: '存储：{backend} · 连接：{connection}',
  backendMemory: '仅内存（存储域不可用，重启后配置会丢失）',
  backendStorage: '已持久化',
  connectionIdle: '空闲',
  connectionConnected: '已连接',
  emailLabel: '邮箱地址',
  emailPlaceholder: 'name@example.com',
  emailKept: '已保存：{value}。留空保持不变。',
  passwordLabel: '授权码',
  passwordPlaceholder: '输入邮箱的 IMAP 授权码',
  passwordKept: '已保存为 ****。留空保持不变。',
  passwordHint: '授权码只保存在 Host 侧并以掩码显示，不会回传到本页面。',
  hostLabel: 'IMAP 服务器',
  hostHint: '留空时按 imap.<邮箱域名> 推导。',
  portLabel: '端口',
  secureLabel: '隐式 TLS（993）。关闭后使用明文连接并自动 STARTTLS。',
  smtpHostLabel: 'SMTP 服务器',
  smtpHostHint: '留空时按 smtp.<邮箱域名> 推导。',
  smtpPortLabel: 'SMTP 端口',
  smtpSecureLabel: '隐式 TLS（465）。关闭后使用明文连接并自动 STARTTLS。',
  save: '保存',
  saving: '正在保存…',
  saved: '邮箱设置已保存。',
  clear: '删除配置',
  clearing: '正在删除…',
  cleared: '邮箱配置已删除。',
  test: '测试连接',
  testing: '正在测试…',
  testOk: '可见 {count} 个文件夹。',
  loading: '正在读取已保存的邮箱设置…',
  remoteMissingTitle: 'Host 未暴露邮箱 Remote。',
  remoteMissingBody: '本面板需要 ctx.ecpanMail 与 Typert Gateway。已配置的邮箱仍可被邮件工具使用，但此页面无法读写配置。请确认 @tigaly/dsh-ecpan-mail 已启用。',
  errorInvalid: 'Host 判定输入非法，请检查邮箱地址、端口与授权码。',
  errorAuth: '邮箱拒绝了该地址或授权码。',
  errorNotConfigured: '尚未配置邮箱。',
  errorConnect: '连不上 IMAP 服务器，请检查服务器名与端口。',
  errorTls: 'TLS 握手失败，请检查 TLS 开关与端口。',
  errorTimeout: 'IMAP 服务器超时未响应。',
  errorCommand: 'IMAP 服务器拒绝了该命令。',
  errorFolder: '该文件夹不存在。',
  errorMessage: '该邮件在文件夹中已不存在。',
  errorStorage: 'Host 无法保存配置。',
  errorGeneric: '请求失败，请重试。',
});

/**
 * Bind one locale to a `t(key, variables)` function.
 * @param {string} [locale] - the Client locale service's current value.
 */
function translator(locale = 'zh') {
  const dictionary = String(locale).toLowerCase().startsWith('en') ? en : zh;
  return (key, variables = {}) => {
    const template = dictionary[key] ?? zh[key] ?? key;
    return template.replace(/\{([A-Za-z]+)\}/g, (match, variable) => (
      Object.hasOwn(variables, variable) ? String(variables[variable]) : match
    ));
  };
}

      module.exports = { NS, en, zh, translator };
    };
    __modules["panel.mjs"] = function (module, __require) {
/**
 * The mailbox configuration form rendered inside the Cloud Space page.
 *
 * It receives the already-authorised `remote.ecpanMail` namespace through the
 * slot's `inject` props, so nothing here reads `ctx` at all. The saved address
 * and code never come back in clear text: the form keeps both fields empty,
 * shows the masked values as placeholders, and only sends what the user typed —
 * an omitted field means "keep the saved value".
 */

const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = __require("react");
const { configPatchOf, formOf, portForSecure, smtpPortForSecure } = __require("form.mjs");
const { translator } = __require("locales.mjs");

const styles = `
.ecpan-mail,.ecpan-mail *{box-sizing:border-box}
.ecpan-mail{display:grid;gap:14px;width:100%;max-width:680px;min-width:0;color:var(--dsw-alias-label-primary);font:inherit}
.ecpan-mail__intro{display:grid;gap:6px;min-width:0}
.ecpan-mail__title{margin:0;font-size:16px;line-height:1.4;font-weight:650}
.ecpan-mail__copy,.ecpan-mail__hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.ecpan-mail__status{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.5}
.ecpan-mail__status-label{font-weight:650;margin-right:6px}
.ecpan-mail__badge{display:inline-flex;align-items:center;min-height:24px;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}
.ecpan-mail__badge[data-tone="ok"]{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.ecpan-mail__card{display:grid;gap:12px;min-width:0;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.ecpan-mail__field{display:grid;gap:6px;min-width:0}
.ecpan-mail__label{font-size:13px;font-weight:600}
.ecpan-mail__input{width:100%;min-width:0;margin:0;padding:7px 9px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.45}
.ecpan-mail__input:focus{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.ecpan-mail__input:disabled{opacity:.58}
.ecpan-mail__row{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-start;min-width:0}
.ecpan-mail__row>.ecpan-mail__field{flex:1 1 180px}
.ecpan-mail__row>.ecpan-mail__field--port{flex:0 0 120px}
.ecpan-mail__toggle{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.5}
.ecpan-mail__toggle input{margin-top:2px}
.ecpan-mail__actions{display:flex;gap:8px;flex-wrap:wrap;min-width:0}
.ecpan-mail__button{min-height:32px;padding:6px 12px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.ecpan-mail__button--primary{border-color:var(--dsw-alias-border-l4)}
.ecpan-mail__button--danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-mail__button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ecpan-mail__button:disabled{opacity:.5;cursor:not-allowed}
.ecpan-mail__button:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.ecpan-mail__notice{margin:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.ecpan-mail__notice[data-tone="error"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.ecpan-mail__notice[data-tone="success"]{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.ecpan-mail__notice[data-tone="warning"]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.ecpan-mail__notice-title{display:block;font-weight:650;margin-bottom:4px}
`;

/** Remote failures are matched by code, never by `instanceof`. */
function failureKey(error) {
  const text = String(error?.code ?? error?.message ?? '');
  if (text.includes('MAIL_INVALID_ARGUMENT')) return 'errorInvalid';
  if (text.includes('MAIL_NOT_CONFIGURED')) return 'errorNotConfigured';
  if (text.includes('MAIL_AUTH_FAILED')) return 'errorAuth';
  if (text.includes('MAIL_CONNECT_FAILED')) return 'errorConnect';
  if (text.includes('MAIL_TLS_FAILED')) return 'errorTls';
  if (text.includes('MAIL_TIMEOUT')) return 'errorTimeout';
  if (text.includes('MAIL_FOLDER_NOT_FOUND')) return 'errorFolder';
  if (text.includes('MAIL_MESSAGE_NOT_FOUND')) return 'errorMessage';
  return 'errorGeneric';
}

/** A generated Remote returns `RemoteResult`, so a business refusal does not reject. */
async function unwrap(call) {
  const result = await call;
  if (result?.ok === true) return result.value;
  if (result?.ok === false) throw result.error;
  throw new Error('ecpan-mail: the Remote returned an invalid result envelope');
}

/**
 * @param {object} props - slot props.
 * @param {Function} [props.t] - locale-bound translator from the slot.
 * @param {string} [props.locale] - current Client locale.
 * @param {{ ecpanMail?: object }} [props.remote] - mounted Remote namespaces.
 * @param {boolean} [props.mounted] - whether the Remote was mounted.
 * @param {'summary'|'page'} [props.view] - the view the plugin manager asks for;
 *   a bundle's configuration is rendered as `page` only.
 */
function MailConfigPanel({ t: suppliedT, locale, remote, mounted: remoteMounted = true, view }) {
  const fallbackT = useMemo(() => translator(locale), [locale]);
  const t = typeof suppliedT === 'function' ? suppliedT : fallbackT;
  // Holding only the authorised nested namespace keeps Cordis' access checks intact.
  const mailbox = useMemo(
    () => (remoteMounted ? remote?.ecpanMail : undefined),
    [remote, remoteMounted],
  );
  const [config, setConfig] = useState(null);
  const [status, setStatus] = useState(null);
  const [form, setForm] = useState(() => formOf(null));
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(Boolean(mailbox));
  const live = useRef(true);
  // The host may hand `t` a fresh identity on each render; keeping the latest
  // one in a ref stops the initial load effect from re-running forever.
  const translate = useRef(t);
  translate.current = t;

  useEffect(() => () => {
    live.current = false;
  }, []);

  const applyConfig = useCallback((value) => {
    setConfig(value);
    setForm(formOf(value));
  }, []);

  useEffect(() => {
    if (!mailbox) {
      setLoading(false);
      return undefined;
    }
    live.current = true;
    setLoading(true);
    unwrap(mailbox.status())
      .then((value) => {
        if (!live.current) return;
        setStatus(value ?? null);
        applyConfig(value?.account ?? null);
      })
      .catch((error) => {
        if (!live.current) return;
        setNotice({ tone: 'error', text: translate.current(failureKey(error)) });
      })
      .finally(() => {
        if (!live.current) return;
        setLoading(false);
      });
    return () => {
      live.current = false;
    };
  }, [mailbox, applyConfig]);

  const update = (key) => (event) => {
    const { value } = event.target;
    setForm((current) => ({ ...current, [key]: value }));
  };

  /** Flipping TLS moves a conventional port with it; a custom port stays put. */
  const toggleSecure = (event) => {
    const secure = event.target.checked;
    setForm((current) => ({ ...current, secure, port: portForSecure(current.port, secure) }));
  };

  /** Same convention for SMTP: 465 <-> 587 only when the port is one of them. */
  const toggleSmtpSecure = (event) => {
    const secure = event.target.checked;
    setForm((current) => ({ ...current, smtpSecure: secure, smtpPort: smtpPortForSecure(current.smtpPort, secure) }));
  };

  const save = useCallback(async () => {
    if (!mailbox || busy) return;
    setBusy('save');
    setNotice(null);
    try {
      // Blank means "keep what is saved": the form never received the real
      // values, so an untouched field must not overwrite them.
      const patch = configPatchOf(form);
      const value = await unwrap(mailbox.save(patch));
      applyConfig(value);
      setStatus((current) => ({ ...(current ?? {}), configured: value.configured === true, account: value }));
      setNotice({ tone: 'success', text: t('saved') });
    } catch (error) {
      setNotice({ tone: 'error', text: t(failureKey(error)) });
    } finally {
      setBusy('');
    }
  }, [mailbox, busy, form, applyConfig, t]);

  const clear = useCallback(async () => {
    if (!mailbox || busy) return;
    setBusy('clear');
    setNotice(null);
    try {
      const value = await unwrap(mailbox.clear());
      applyConfig(value);
      setStatus({ configured: false, account: value, connection: 'idle', backend: status?.backend ?? 'memory' });
      setNotice({ tone: 'success', text: t('cleared') });
    } catch (error) {
      setNotice({ tone: 'error', text: t(failureKey(error)) });
    } finally {
      setBusy('');
    }
  }, [mailbox, busy, applyConfig, status, t]);

  const probe = useCallback(async () => {
    if (!mailbox || busy) return;
    setBusy('probe');
    setNotice(null);
    try {
      const value = await unwrap(mailbox.probe());
      setNotice({ tone: 'success', text: t('testOk', { count: value?.folders ?? 0 }) });
    } catch (error) {
      setNotice({ tone: 'error', text: t(failureKey(error)) });
    } finally {
      setBusy('');
    }
  }, [mailbox, busy, t]);

  // The keyed bundle-config slot only ever renders the page view; anything else
  // (a future summary projection) must not draw a second form.
  if (view === 'summary') return null;

  if (!mailbox) {
    return h('section', { className: 'ecpan-mail', 'data-testid': 'ecpan-mail-panel' },
      h('style', null, styles),
      h('div', { className: 'ecpan-mail__notice', 'data-tone': 'warning' },
        h('strong', { className: 'ecpan-mail__notice-title' }, t('remoteMissingTitle')),
        h('p', { className: 'ecpan-mail__hint' }, t('remoteMissingBody'))));
  }

  const configured = config?.configured === true;
  const backend = status?.backend === 'storage' ? t('backendStorage') : t('backendMemory');
  const disabled = busy !== '' || loading;
  // The default server is derived from the address being entered, never a
  // hard-coded host: `imap.<domain>` is what the Host will use when it is left
  // blank, so the placeholder shows exactly that.
  const typedDomain = form.email.includes('@') ? form.email.slice(form.email.lastIndexOf('@') + 1).trim() : '';
  const hostPlaceholder = typedDomain === '' ? 'imap.example.com' : `imap.${typedDomain}`;
  const smtpHostPlaceholder = typedDomain === '' ? 'smtp.example.com' : `smtp.${typedDomain}`;

  return h('section', { className: 'ecpan-mail', 'data-testid': 'ecpan-mail-panel' },
    h('style', null, styles),
    h('div', { className: 'ecpan-mail__status' },
      h('span', { className: 'ecpan-mail__badge', 'data-tone': configured ? 'ok' : undefined },
        configured ? t('configured') : t('notConfigured')),
      configured && config?.email
        ? h('span', null, h('span', { className: 'ecpan-mail__status-label' }, t('emailLabel')), config.email)
        : null,
      h('span', null,
        h('span', { className: 'ecpan-mail__status-label' }, t('statusLine', {
          backend,
          connection: status?.connection === 'connected' ? t('connectionConnected') : t('connectionIdle'),
        })))),

    loading ? h('p', { className: 'ecpan-mail__hint' }, t('loading')) : null,

    h('div', { className: 'ecpan-mail__card' },
      h('label', { className: 'ecpan-mail__field' },
        h('span', { className: 'ecpan-mail__label' }, t('emailLabel')),
        h('input', {
          className: 'ecpan-mail__input',
          type: 'email',
          autoComplete: 'off',
          value: form.email,
          placeholder: configured && config?.email ? config.email : t('emailPlaceholder'),
          disabled,
          'data-testid': 'mail-email',
          onChange: update('email'),
        }),
        configured && config?.email
          ? h('span', { className: 'ecpan-mail__hint' }, t('emailKept', { value: config.email }))
          : null),

      h('label', { className: 'ecpan-mail__field' },
        h('span', { className: 'ecpan-mail__label' }, t('passwordLabel')),
        h('input', {
          className: 'ecpan-mail__input',
          type: 'password',
          autoComplete: 'new-password',
          value: form.password,
          placeholder: configured ? t('passwordKept') : t('passwordPlaceholder'),
          disabled,
          'data-testid': 'mail-password',
          onChange: update('password'),
        }),
        h('span', { className: 'ecpan-mail__hint' }, t('passwordHint'))),

      h('div', { className: 'ecpan-mail__row' },
        h('label', { className: 'ecpan-mail__field' },
          h('span', { className: 'ecpan-mail__label' }, t('hostLabel')),
          h('input', {
            className: 'ecpan-mail__input',
            type: 'text',
            autoComplete: 'off',
            value: form.host,
            placeholder: hostPlaceholder,
            disabled,
            'data-testid': 'mail-host',
            onChange: update('host'),
          }),
          h('span', { className: 'ecpan-mail__hint' }, t('hostHint'))),
        h('label', { className: 'ecpan-mail__field ecpan-mail__field--port' },
          h('span', { className: 'ecpan-mail__label' }, t('portLabel')),
          h('input', {
            className: 'ecpan-mail__input',
            type: 'number',
            inputMode: 'numeric',
            min: 1,
            max: 65535,
            value: form.port,
            disabled,
            'data-testid': 'mail-port',
            onChange: update('port'),
          }))),

      h('label', { className: 'ecpan-mail__toggle' },
        h('input', {
          type: 'checkbox',
          checked: form.secure,
          disabled,
          'data-testid': 'mail-secure',
          onChange: toggleSecure,
        }),
        h('span', { className: 'ecpan-mail__hint' }, t('secureLabel'))),

      h('div', { className: 'ecpan-mail__row' },
        h('label', { className: 'ecpan-mail__field' },
          h('span', { className: 'ecpan-mail__label' }, t('smtpHostLabel')),
          h('input', {
            className: 'ecpan-mail__input',
            type: 'text',
            autoComplete: 'off',
            value: form.smtpHost,
            placeholder: smtpHostPlaceholder,
            disabled,
            'data-testid': 'mail-smtp-host',
            onChange: update('smtpHost'),
          }),
          h('span', { className: 'ecpan-mail__hint' }, t('smtpHostHint'))),
        h('label', { className: 'ecpan-mail__field ecpan-mail__field--port' },
          h('span', { className: 'ecpan-mail__label' }, t('smtpPortLabel')),
          h('input', {
            className: 'ecpan-mail__input',
            type: 'number',
            inputMode: 'numeric',
            min: 1,
            max: 65535,
            value: form.smtpPort,
            disabled,
            'data-testid': 'mail-smtp-port',
            onChange: update('smtpPort'),
          }))),

      h('label', { className: 'ecpan-mail__toggle' },
        h('input', {
          type: 'checkbox',
          checked: form.smtpSecure,
          disabled,
          'data-testid': 'mail-smtp-secure',
          onChange: toggleSmtpSecure,
        }),
        h('span', { className: 'ecpan-mail__hint' }, t('smtpSecureLabel')))),

    h('div', { className: 'ecpan-mail__actions' },
      h('button', {
        type: 'button',
        className: 'ecpan-mail__button ecpan-mail__button--primary',
        disabled,
        'data-testid': 'mail-save',
        onClick: () => { void save(); },
      }, busy === 'save' ? t('saving') : t('save')),
      h('button', {
        type: 'button',
        className: 'ecpan-mail__button',
        disabled: disabled || !configured,
        'data-testid': 'mail-test',
        onClick: () => { void probe(); },
      }, busy === 'probe' ? t('testing') : t('test')),
      h('button', {
        type: 'button',
        className: 'ecpan-mail__button ecpan-mail__button--danger',
        disabled: disabled || !configured,
        'data-testid': 'mail-clear',
        onClick: () => { void clear(); },
      }, busy === 'clear' ? t('clearing') : t('clear'))),

    notice
      ? h('p', { className: 'ecpan-mail__notice', 'data-tone': notice.tone, 'data-testid': 'mail-notice' }, notice.text)
      : null);
}

      module.exports = { MailConfigPanel };
    };
    __modules["form.mjs"] = function (module, __require) {
/**
 * The mailbox form's data handling, kept free of React so it can be unit
 * tested (and so a mistake here cannot be hidden behind a component stub).
 *
 * Two rules carry the security and the UX of the panel:
 *
 * 1. The saved address and authorization code never enter the inputs. `formOf`
 *    returns empty strings for both, so a save can never write the mask `****`
 *    back over the real code; blank means "keep what is saved".
 * 2. Blank fields are omitted from the patch instead of being sent as empty
 *    strings: the Host then keeps (or derives) the value, which is exactly what
 *    the form hints promise.
 */

/**
 * Build the editable form state from the masked configuration.
 * @param {{ email?: string, host?: string, port?: number, secure?: boolean }|null} config
 * @returns {{ email: string, password: string, host: string, port: string, secure: boolean }}
 */
function formOf(config) {
  return {
    email: '',
    password: '',
    host: typeof config?.host === 'string' ? config.host : '',
    port: Number.isInteger(config?.port) ? String(config.port) : '',
    secure: config?.secure !== false,
    smtpHost: typeof config?.smtpHost === 'string' ? config.smtpHost : '',
    smtpPort: Number.isInteger(config?.smtpPort) ? String(config.smtpPort) : '',
    smtpSecure: config?.smtpSecure !== false,
  };
}

/**
 * Build the Host patch from the form.
 *
 * Only fields the user actually filled in are sent; `secure` is always sent
 * because a checkbox always has a real current value. A port that is blank or
 * out of range is omitted so the Host keeps or derives it, rather than the page
 * sending `Number('')`, which is `0` and would be rejected as invalid.
 *
 * @param {{ email?: string, password?: string, host?: string, port?: string|number, secure?: boolean }} form
 * @returns {object} configuration patch for the Remote `save` endpoint.
 */
function configPatchOf(form) {
  const patch = { secure: form?.secure === true, smtpSecure: form?.smtpSecure === true };
  const email = typeof form?.email === 'string' ? form.email.trim() : '';
  if (email !== '') patch.email = email;
  const password = typeof form?.password === 'string' ? form.password : '';
  if (password !== '') patch.password = password;
  const host = typeof form?.host === 'string' ? form.host.trim() : '';
  if (host !== '') patch.host = host;
  const port = Number(String(form?.port ?? '').trim());
  if (Number.isInteger(port) && port >= 1 && port <= 65535) patch.port = port;
  const smtpHost = typeof form?.smtpHost === 'string' ? form.smtpHost.trim() : '';
  if (smtpHost !== '') patch.smtpHost = smtpHost;
  const smtpPort = Number(String(form?.smtpPort ?? '').trim());
  if (Number.isInteger(smtpPort) && smtpPort >= 1 && smtpPort <= 65535) patch.smtpPort = smtpPort;
  return patch;
}

/**
 * The port to show after flipping the TLS switch, when the current port is one
 * of the two conventional defaults. A custom port is left alone.
 * @param {string} port - current form port.
 * @param {boolean} secure - the new TLS switch state.
 * @returns {string} the port to display.
 */
function portForSecure(port, secure) {
  if (port === '993' && secure === false) return '143';
  if (port === '143' && secure === true) return '993';
  return port;
}

/**
 * The SMTP port to show after flipping its TLS switch, mirroring portForSecure:
 * only the conventional 465 / 587 pair is adjusted, a custom port is left alone.
 */
function smtpPortForSecure(port, secure) {
  if (port === '465' && secure === false) return '587';
  if (port === '587' && secure === true) return '465';
  return port;
}

      module.exports = { formOf, configPatchOf, portForSecure, smtpPortForSecure };
    };
    __modules["remote-contribution.mjs"] = function (module, __require) {
/**
 * The Host-for-Client Remote descriptor for the mailbox panel.
 *
 * Endpoints must mirror the Host's `MAIL_REMOTE_METHODS` one for one, under the
 * `ecpanMail` wire namespace; `scripts/check.mjs` compares both sides of the
 * built artifacts so the two cannot drift apart silently.
 */

const { z } = __require("zod");
const { createMailRemoteInfo } = __require("remote-info.mjs");

const MAIL_REMOTE_PACKAGE = '@tigaly/dsh-ecpan-mail';
const MAIL_REMOTE_NAMESPACE = 'ecpanMail';

const CONFIG = () => z.object({
  configured: z.boolean(),
  email: z.string(),
  password: z.string(),
  host: z.string(),
  port: z.number(),
  secure: z.boolean(),
  smtpHost: z.string(),
  smtpPort: z.number(),
  smtpSecure: z.boolean(),
});

const CONFIG_PATCH = () => z.object({
  email: z.string(),
  password: z.string(),
  host: z.string(),
  port: z.number(),
  secure: z.boolean(),
  smtpHost: z.string(),
  smtpPort: z.number(),
  smtpSecure: z.boolean(),
}).partial();

const STATUS = () => z.object({
  configured: z.boolean(),
  account: CONFIG(),
  connection: z.union([z.literal('connected'), z.literal('idle')]),
  backend: z.string(),
});

const PROBE = () => z.object({
  ok: z.boolean(),
  folders: z.number(),
});

function codec(create, { description, jsonSchema, jsonSchemaError } = {}) {
  return {
    mode: 'strict',
    typeSymbol: `${MAIL_REMOTE_PACKAGE}#remote`,
    create,
    ...(description === undefined ? {} : { description }),
    ...(jsonSchema === undefined ? {} : { jsonSchema }),
    ...(jsonSchemaError === undefined ? {} : { jsonSchemaError }),
  };
}

function parameter(name, description, create, projection) {
  return {
    name,
    description,
    source: 'json',
    codec: codec(create, projection),
    strictCodec: codec(create, projection),
  };
}

const opaqueSchema = 'typert tool schema: this value is a plain JSON object whose fields the panel reads directly';

const MAIL_REMOTE = createMailRemoteInfo({
  package: MAIL_REMOTE_PACKAGE,
  methods: {
    [`${MAIL_REMOTE_NAMESPACE}/get`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'The saved mailbox settings, always masked: the address as li***@domain and the authorization code as ****.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(CONFIG, { description: 'Masked mailbox settings.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/save`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Merge a configuration patch into the saved mailbox settings and return the masked result. An omitted password keeps the saved authorization code.',
      invocation: { kind: 'direct' },
      parameters: [parameter('patch', 'Settings to save; every field is optional.', CONFIG_PATCH, { jsonSchemaError: opaqueSchema })],
      result: codec(CONFIG, { description: 'Masked mailbox settings after saving.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/clear`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Forget the mailbox settings and close the IMAP connection.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(CONFIG, { description: 'The unconfigured (masked) state.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/status`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Read-only diagnostics: configured state, masked settings, connection state and storage backend.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(STATUS, { description: 'Panel diagnostics.', jsonSchemaError: opaqueSchema }),
    },
    [`${MAIL_REMOTE_NAMESPACE}/probe`]: {
      service: MAIL_REMOTE_NAMESPACE,
      description: 'Connect with the saved settings and count the folders that are visible.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(PROBE, { description: 'Connection probe result.', jsonSchemaError: opaqueSchema }),
    },
  },
}, z);

      module.exports = { MAIL_REMOTE_PACKAGE, MAIL_REMOTE_NAMESPACE, MAIL_REMOTE };
    };
    __modules["remote-info.mjs"] = function (module, __require) {
/**
 * Minimal `createTypertRemoteInfo` for the Client bundle.
 *
 * Why a local copy instead of the package: this repository builds its Client
 * artifact with `scripts/build.mjs` and ships no bundler, so a runtime
 * `require('@deepseek-ai/dsh-typert-protocol/remote-info')` would be a module
 * the Web shell's table does not serve. The function has no runtime imports
 * (its only dependency is the caller-supplied Zod), so reproducing it keeps the
 * artifact self-contained without changing behaviour.
 *
 * Shape verified against
 * `@deepseek-ai/dsh-typert-protocol/lib/types/remote-info.js` in the running
 * DSH (0.3.0-rc.5): descriptors carry `id/namespace/method/parameters/result`
 * plus lazy `input()` / `invoke()` for direct endpoints.
 */

/**
 * @param {{ package: string, methods: Record<string, object> }} spec - generated-method facts.
 * @param {object} zod - the Client's Zod runtime.
 * @returns {{ package: string, descriptors: object[], methods: Record<string, object> }}
 */
function createMailRemoteInfo(spec, zod) {
  return new MailRemoteInfo(spec, zod);
}

/** Whether a live descriptor exposes the generated direct-call surface. */
function isMailRemoteMethod(descriptor) {
  return descriptor.invocation.kind === 'direct' && descriptor.result.mode === 'strict'
    && 'input' in descriptor && typeof descriptor.input === 'function'
    && 'invoke' in descriptor && typeof descriptor.invoke === 'function';
}

class MailRemoteInfo {
  constructor(spec, zod) {
    this.spec = spec;
    this.zod = zod;
    this.index = undefined;
  }

  get package() {
    return this.spec.package;
  }

  get descriptors() {
    return this.resolve().descriptors;
  }

  get methods() {
    return this.resolve().methods;
  }

  resolve() {
    if (this.index !== undefined) return this.index;
    const zod = this.zod;
    const descriptors = [];
    const methods = Object.create(null);
    for (const [endpoint, definition] of Object.entries(this.spec.methods)) {
      const separator = endpoint.indexOf('/');
      const namespace = endpoint.slice(0, separator);
      const method = endpoint.slice(separator + 1);
      const parameters = definition.parameters.map((parameter) => ({ ...parameter, wire: parameter.wire ?? parameter.name }));
      const descriptor = {
        ...definition,
        id: `${this.spec.package}#${endpoint}`,
        namespace,
        method,
        parameters,
        result: definition.result.description === undefined ? definition.result : new ResultValue(definition.result),
      };
      if (definition.invocation.kind === 'direct') {
        const inputs = [];
        methods[endpoint] = Object.assign(descriptor, {
          input(options) {
            const strict = options?.strict === true;
            return (inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, zod));
          },
          invoke(remote, input, signal) {
            const named = input;
            const values = parameters.map((parameter) => named[parameter.wire]);
            if (definition.cancellation !== undefined) values.push(signal);
            // Namespace access keeps the Gateway's mount checks and receiver policy.
            const receiver = Reflect.get(remote, namespace);
            return Reflect.get(receiver, method).apply(receiver, values);
          },
        });
      }
      descriptors.push(descriptor);
    }
    this.index = { descriptors, methods };
    return this.index;
  }
}

function optional(parameter) {
  return parameter.source === 'json' && parameter.acceptsUndefined === true;
}

class NamedInput {
  constructor(parameters, strict, zod) {
    this.parameters = parameters;
    this.strict = strict;
    this.zod = zod;
    this.schema = undefined;
    this.projection = undefined;
    this.create = () => (this.schema ??= this.zod.strictObject(Object.fromEntries(this.parameters.map((parameter) => {
      const value = this.codec(parameter).create();
      return [parameter.wire, optional(parameter) ? value.optional() : value.nonoptional()];
    }))));
  }

  codec(parameter) {
    return this.strict ? parameter.strictCodec : parameter.codec;
  }

  get jsonSchema() {
    return this.project().jsonSchema;
  }

  get jsonSchemaError() {
    return this.project().jsonSchemaError;
  }

  project() {
    if (this.projection !== undefined) return this.projection;
    const unavailable = this.parameters.find((parameter) => this.codec(parameter).jsonSchema === undefined);
    if (unavailable !== undefined) {
      this.projection = {
        jsonSchemaError: this.codec(unavailable).jsonSchemaError ?? `No JSON Schema for parameter ${unavailable.wire}`,
      };
      return this.projection;
    }
    this.projection = {
      jsonSchema: {
        type: 'object',
        properties: Object.fromEntries(this.parameters.map((parameter) => [parameter.wire, {
          ...this.codec(parameter).jsonSchema,
          ...(parameter.description === undefined ? {} : { description: parameter.description }),
        }])),
        required: this.parameters.filter((parameter) => !optional(parameter)).map((parameter) => parameter.wire),
        additionalProperties: false,
      },
    };
    return this.projection;
  }
}

class ResultValue {
  constructor(spec) {
    this.spec = spec;
    this.projection = undefined;
  }

  get mode() { return this.spec.mode; }
  get typeSymbol() { return this.spec.typeSymbol; }
  get create() { return this.spec.create; }
  get decode() { return this.spec.decode; }
  get encode() { return this.spec.encode; }
  get description() { return this.spec.description; }
  get jsonSchemaError() { return this.spec.jsonSchemaError; }

  get jsonSchema() {
    if (this.projection === undefined) {
      const schema = this.spec.jsonSchema;
      this.projection = { value: schema === undefined ? undefined : { ...schema, description: this.spec.description } };
    }
    return this.projection.value;
  }
}

      module.exports = { createMailRemoteInfo, isMailRemoteMethod };
    };
    return __require("index.mjs");
  },
});
