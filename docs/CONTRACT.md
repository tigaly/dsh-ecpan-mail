# 模块契约

并行开发的唯一约定。**改这里要先改契约，不要在实现里各自发明。**

## 1. 数据模型

### 1.1 `FolderInfo`

```js
{
  path: string,        // IMAP 原始路径，可能含层次分隔符，例如 "INBOX" 或 "&ZTZO9nux-"
  name: string,        // 解码后的可读名（modified UTF-7 已解码）
  delimiter: string,   // 层次分隔符，常见 "/"；服务器可返回空串表示扁平
  flags: string[],     // 原始标志，如 ["\\HasNoChildren", "\\Noselect"]
  selectable: boolean, // false 当 flags 含 \Noselect
}
```

### 1.2 `FolderStatus`

```js
{
  path: string,
  exists: number,      // 该文件夹邮件总数
  recent: number,
  unseen: number,
  uidValidity: number,
  uidNext: number,
}
```

### 1.3 `HeaderSummary`

```js
{
  uid: number,
  subject: string,
  from: Address[],
  to: Address[],
  date: string | null,   // ISO 8601；解析失败为 null
  flags: string[],       // 如 ["\\Seen", "\\Flagged"]
  size: number,          // 字节
  messageId: string | null,
}

// Address
{ name: string, address: string }   // name 可能为空串，address 小写
```

### 1.4 `ParsedMessage`

```js
{
  uid: number,
  subject: string,
  from: Address[],
  to: Address[],
  cc: Address[],
  date: string | null,
  messageId: string | null,
  inReplyTo: string | null,
  references: string[],
  text: string,          // 纯文本正文；没有则为空串
  html: string,          // HTML 正文原文；没有则为空串
  attachments: AttachmentMeta[],
  size: number,
}

// AttachmentMeta
{
  filename: string,      // 已解码；缺失时为 "attachment-<n>"
  contentType: string,
  size: number,          // 解码后字节数
  contentId: string | null,
  inline: boolean,       // Content-Disposition: inline
  index: number,         // 在本封邮件附件里的 0-based 序号
}
```

## 2. 邮件服务

`src/mail/mailbox.mjs` 导出工厂函数 `createMailbox`。

**实现基于成熟库，不自研协议**：`imapflow`（IMAP 客户端）与 `mailparser`（MIME 解析）。自研 IMAP 报文、字面量、modified UTF-7、多层 multipart、字符集转换与 RFC 2047 已被明确否决——这些都有经生产验证的实现，重写只会引入边界 bug。

```js
createMailbox({
  host: string,
  port: number,
  secure: boolean,           // true = 隐式 TLS（993）
  user: string,
  password: string,
  connectTimeoutMs?: number,  // 默认 15000
  commandTimeoutMs?: number,  // 默认 30000
  logger?: { debug?, info?, warn?, error? },
})
```

方法（全部返回 Promise）：

| 方法 | 返回 | 说明 |
|---|---|---|
| `connect()` | `{ greeting, capabilities: string[] }` | 建连 + 可选 STARTTLS + LOGIN。已有连接时幂等返回。 |
| `listFolders()` | `FolderInfo[]` | `LIST "" "*"`，并解码 modified UTF-7 得到 `name`。 |
| `openFolder(path, { readOnly })` | `FolderStatus` | `SELECT` 或 `EXAMINE`。切换文件夹后续命令都作用于它。 |
| `listMessages({ offset, limit, unreadOnly, since, before })` | `{ total, messages: HeaderSummary[] }` | 按 UID 倒序（最新在前）。`offset` 0-based；`limit` 默认 20、上限 100。`since`/`before` 接受 ISO 日期字符串。 |
| `fetchMessage(uid, { markSeen, maxBytes })` | `ParsedMessage` | 默认**不改变 \Seen**（imapflow 的 `download` 走 BODY.PEEK）；只有 `markSeen: true` 才标记已读。`maxBytes` 默认 5 MiB，走 imapflow 的流式限流；真碰到上限且原邮件更大时置 `truncated: true`。 |
| `setFlags(uid, { add, remove })` | `void` | 走 `UID STORE ±FLAGS (...)`。`add`/`remove` 为 `"\Seen"` 这类字符串数组。 |
| `search({ unseenOnly, subject, from, since, before })` | `{ uids: number[] }` | 组合成 IMAP `SEARCH` 条件；无条件是非法输入。 |
| `close()` | `void` | `LOGOUT` 并释放 socket；重复调用安全。 |

**硬约束**

1. **读邮件默认不得改变已读状态**（必须 `BODY.PEEK`）。只有显式 `markSeen: true` 才允许。
2. 每条命令都要有超时保护，超时后连接标记为不可用并抛 `MAIL_TIMEOUT`。
3. 密码、完整 LOGIN 命令**不得**进入日志或错误消息；错误消息里一律替换为 `***`。
4. `flat`/`delimiter` 为空的服务器要能正常解析（不要假设一定有层级）。
5. 服务器返回的非 ASCII 文件夹名按 **modified UTF-7**（RFC 3501 §5.1.3）解码。

## 3. MIME 解析

`src/mail/mime.mjs` 导出：

```js
export function parseMime(raw: Buffer | string, { maxBytes?: number }): ParsedRaw
export function decodeHeaderValue(value: string): string        // RFC 2047 编码字
export function decodeQuotedPrintable(buf: Buffer): Buffer
export function decodeModifiedUtf7(input: string): string
export function encodeModifiedUtf7(input: string): string
```

`ParsedRaw` 与 `ParsedMessage` 同构，但**没有 `uid`**（由调用方填）。

**硬约束**

1. 只解析，不联网、不写盘。
2. 附件只产出元数据 + 解码后的字节（`content: Buffer`），**不要在解析层落盘**。
3. `maxBytes` 默认 25MB；超过时正文截断并把 `truncated: true` 记在返回值上，不抛错。
4. 传输编码支持 `base64`、`quoted-printable`、`7bit`/`8bit`/`binary`；未知编码原样保留并标记。
5. 字符集：至少支持 `utf-8`、`gb18030`/`gbk`、`big5`、`iso-8859-1`、`us-ascii`；未知字符集按 `utf-8` 尽力解码并标 `charsetFallback: true`。
6. 多层 `multipart/*` 要递归；`message/rfc822` 作为附件处理。

## 4. 错误码

统一 `MailError extends Error`，带 `code` 与可选 `reason`（`src/mail/errors.mjs`）。

| code | 触发 |
|---|---|
| `MAIL_INVALID_ARGUMENT` | 参数缺失或类型错 |
| `MAIL_NOT_CONNECTED` | 未 connect 就调方法 |
| `MAIL_CONNECT_FAILED` | TCP 建连失败、DNS 失败 |
| `MAIL_TLS_FAILED` | 隐式 TLS 或 STARTTLS 握手失败 |
| `MAIL_AUTH_FAILED` | LOGIN 被拒（含密码错误、授权码失效） |
| `MAIL_COMMAND_FAILED` | 服务器回 `NO`/`BAD`；`reason` 放脱敏后的响应 |
| `MAIL_FOLDER_NOT_FOUND` | SELECT 不存在的文件夹 |
| `MAIL_MESSAGE_NOT_FOUND` | 指定 uid 查不到 |
| `MAIL_TIMEOUT` | 建连/命令超时 |
| `MAIL_NOT_CONFIGURED` | 没配置邮箱账号（上层用） |
| `MAIL_DECODE_FAILED` | MIME 解析不可恢复的错误 |

## 5. 插件层（外壳）

`src/index.mjs`（Host 侧）职责：

1. 读配置（邮箱地址、授权码、服务器、端口、TLS），用 `storageDomain` 持久化；**授权码写入后只回显掩码**（`****`）。
2. 维护连接池：同一时刻最多一条 IMAP 连接，命令串行；空闲 60s 断开。
3. 注册工具（见 §6）。
4. 暴露 `ctx.ecpanMail` 服务给面板与工具共用。

`src/client/`（Client 侧）职责：在本插件的插件详情页注册原生配置面板，槽位为带 key 的 `plugins.bundle.config`（key = 包名 `@tigaly/dsh-ecpan-mail`，由插件管理器按视图 `page` 渲染）。邮件能力独立于云空间三件套，因此**不寄生于** `ecpan-cloud.*` 子槽位，也不占用左侧导航（`main` / `sidebar.panellist`），单独安装本插件即可在「插件 → 云空间邮箱」配置。

## 6. 工具

| 工具名 | 参数 | 返回 |
|---|---|---|
| `mail_list_folders` | 无 | `{ folders: FolderInfo[] }` |
| `mail_list_messages` | `{ folder?, offset?, limit?, unreadOnly?, since?, before? }` | `{ folder, total, messages: HeaderSummary[] }` |
| `mail_read_message` | `{ uid, folder?, markSeen? }` | `{ message: ParsedMessage, attachments: AttachmentMeta[] }` |
| `mail_search` | `{ folder?, unseenOnly?, subject?, from?, since?, before?, limit? }` | `{ folder, uids, total }` |
| `mail_mark_read` | `{ uid, folder?, seen? }` | `{ uid, flags }` |
| `mail_send` | `{ to, cc?, bcc?, subject?, text?, html? }` | `{ from, to, subject, messageId, accepted, rejected, response }` |

`folder` 省略时用 `INBOX`。

工具错误统一返回 `{ ok: false, code, reason }`，不抛到 agent 层。
