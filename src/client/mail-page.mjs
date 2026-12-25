/**
 * The mailbox page and its sidebar entry.
 *
 * Mail lives in the main area, opened from the left navigation — the same
 * shape the Cloud Space page uses — so its settings are not buried inside the
 * plugin detail page. Registration is done from inside `ctx.inject(['layout'])`
 * because `main` and `sidebar.panellist` are declared by the layout plugin,
 * not by this one.
 */

import { createElement as h } from 'react';
import { MailConfigPanel } from './panel.mjs';
import { NS, translator } from './locales.mjs';

/** The one id both halves of the navigation entry carry: the sidebar row opens the page whose key equals it. */
export const MAIL_PAGE_ID = 'ecpan-mail';
/** Right after the Cloud Space page in the sidebar. */
export const MAIL_PAGE_ORDER = 13;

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
export function createMailPage({ t, remote, mounted }) {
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
export function registerMailPage(ctx, options = {}) {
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
