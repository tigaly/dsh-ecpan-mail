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
export function formOf(config) {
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
export function configPatchOf(form) {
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
export function portForSecure(port, secure) {
  if (port === '993' && secure === false) return '143';
  if (port === '143' && secure === true) return '993';
  return port;
}

/**
 * The SMTP port to show after flipping its TLS switch, mirroring portForSecure:
 * only the conventional 465 / 587 pair is adjusted, a custom port is left alone.
 */
export function smtpPortForSecure(port, secure) {
  if (port === '465' && secure === false) return '587';
  if (port === '587' && secure === true) return '465';
  return port;
}
