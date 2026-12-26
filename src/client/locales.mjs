/**
 * Panel copy (zh/en) for the mailbox configuration form.
 *
 * Every string the panel renders comes from here; the Host never sends display
 * text. The namespace doubles as the slot's `locale` option so `t` is already
 * bound when the slot mounts the component.
 */

export const NS = 'ecpanMail';

export const en = Object.freeze({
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

export const zh = Object.freeze({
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
export function translator(locale = 'zh') {
  const dictionary = String(locale).toLowerCase().startsWith('en') ? en : zh;
  return (key, variables = {}) => {
    const template = dictionary[key] ?? zh[key] ?? key;
    return template.replace(/\{([A-Za-z]+)\}/g, (match, variable) => (
      Object.hasOwn(variables, variable) ? String(variables[variable]) : match
    ));
  };
}
