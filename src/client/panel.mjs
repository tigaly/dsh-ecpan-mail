/**
 * The mailbox configuration form rendered on this bundle's own page in the
 * Plugins page (`plugins.bundle.config`, keyed by the bundle package name).
 *
 * It receives the already-authorised `remote.ecpanMail` namespace through the
 * slot's `inject` props, so nothing here reads `ctx` at all. The saved address
 * and code never come back in clear text: the form keeps both fields empty,
 * shows the masked values as placeholders, and only sends what the user typed —
 * an omitted field means "keep the saved value".
 */

import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { configPatchOf, formOf, portForSecure, smtpPortForSecure } from './form.mjs';
import { translator } from './locales.mjs';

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
export function MailConfigPanel({ t: suppliedT, locale, remote, mounted: remoteMounted = true, view }) {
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
