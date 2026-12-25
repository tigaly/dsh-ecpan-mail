/**
 * Client half of the mailbox plugin.
 *
 * Registers one configuration panel on the Cloud Space page's `ecpan-cloud.mail`
 * sub-slot and nothing else: the plugin detail page stays documentation only,
 * so the same form never appears twice.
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

export const inject = ['remote', 'slots', 'locale'];
export const BUNDLE = MAIL_REMOTE_PACKAGE;

/**
 * The sub-slot the Cloud Space page (`@tigaly/dsh-ecpan-cloud`) renders. Both
 * sides meet on this exact string; neither imports the other's Client module.
 * Without that page the injection stays pending, which is legal for Cordis.
 */
export const ECPAN_CLOUD_MAIL_SLOT = 'ecpan-cloud.mail';

function registerPanel(scope, remote, mounted) {
  const injectProps = () => ({ remote, mounted });
  // Owned by this context: unloading the plugin removes the panel with it.
  scope.effect(() => scope.slots.inject(ECPAN_CLOUD_MAIL_SLOT, () => scope.slots.register({
    name: ECPAN_CLOUD_MAIL_SLOT,
    locale: NS,
    inject: injectProps,
  }, MailConfigPanel)), 'ecpan-mail-ui: panel');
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
