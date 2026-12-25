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

import { MailConfigPanel } from './panel.mjs';
import { NS, en, zh } from './locales.mjs';
import { MAIL_REMOTE, MAIL_REMOTE_PACKAGE } from './remote-contribution.mjs';
import { registerMailPage } from './mail-page.mjs';

export const inject = ['remote', 'slots', 'locale'];
export const BUNDLE = MAIL_REMOTE_PACKAGE;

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
export async function apply(ctx) {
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

export { MailConfigPanel } from './panel.mjs';
export { NS, en, zh, translator } from './locales.mjs';
export { MAIL_REMOTE, MAIL_REMOTE_NAMESPACE, MAIL_REMOTE_PACKAGE } from './remote-contribution.mjs';
export { registerMailPage, createMailPage, MAIL_PAGE_ID, MAIL_PAGE_ORDER } from './mail-page.mjs';
