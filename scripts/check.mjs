#!/usr/bin/env node
/**
 * `npm run check`: the mechanical contract for this package.
 *
 * It builds both artifacts first, then asserts the parts that can silently rot:
 * the manifest's exports/files, a bundle patch that inserts only this plugin's
 * row, complete bilingual detail metadata whose `meta.detail` really exists, the
 * Host artifact's loadability and tool behaviour, and the Client artifact's
 * module-loader format, slot and Remote endpoints.
 *
 * Exit code 0 plus one explicit pass line; every failure aborts with the
 * assertion that failed.
 */

import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { runBuild } from './build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');
const libDir = join(root, 'lib');
const read = (path) => readFile(resolve(root, path), 'utf8');

async function listSourceModules(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listSourceModules(full)));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(full);
  }
  return files;
}

/* ------------------------------------------------------------- manifest */

const manifest = JSON.parse(await read('package.json'));
assert.equal(manifest.name, '@tigaly/dsh-ecpan-mail', 'package.json name');
assert.equal(manifest.type, 'module', 'the package must stay ESM');
assert.equal(manifest.main, './lib/index.js', 'main must point at the Host artifact');
assert.equal(manifest.exports?.['.'], './lib/index.js', 'exports["."] must point at the Host artifact');
assert.equal(manifest.exports?.['./client'], './lib/client.js', 'exports["./client"] is required for the Web half');
assert.equal(manifest.exports?.['./locale/*.json'], './locale/*.json', 'exports["./locale/*.json"] is required for Plugin Manager');
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml', 'dsh.bundle.patch must name the bundle patch');
assert.equal(manifest.dsh?.client?.platform, 'web', 'the Client half must declare the web platform');
assert.ok(Array.isArray(manifest.files), 'package.json files must be an array');
for (const required of ['lib', 'locale/*.json']) {
  assert.ok(manifest.files.includes(required), `package.json files must include "${required}"`);
}
for (const injected of ['@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-layout']) {
  assert.ok(manifest.dsh?.client?.inject?.includes(injected), `dsh.client.inject must list ${injected}`);
}

/* --------------------------------------------------------- bundle patch */

const patch = await read('cordis.patch.yml');
const patchBody = patch
  .split(/\r?\n/)
  .map((line) => line.trimEnd())
  .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
assert.equal(patchBody.length, 3, `cordis.patch.yml must insert exactly one row (got ${patchBody.length} significant lines)`);
assert.match(patchBody[0], /^-\s*insert:$/u, 'the patch must append one insert block');
assert.match(patchBody[1], /^\s+-\s*id:\s*ecpan-mail$/u, 'the inserted row id must be ecpan-mail');
assert.match(patchBody[2], /^\s+name:\s*['"]?@tigaly\/dsh-ecpan-mail['"]?$/u, 'the inserted row must point at this package');
assert.doesNotMatch(patch, /\bdisabled\s*:/u, 'the patch must not disable or reorder official rows');
assert.doesNotMatch(patch, /\bisolate\s*:/u, 'the patch must not isolate any service');

/* -------------------------------------------------------------- locales */

for (const [file, language] of [['zh.json', 'zh'], ['en.json', 'en']]) {
  const document = JSON.parse(await read(join('locale', file)));
  for (const field of ['title', 'description', 'detail']) {
    const value = document.meta?.[field];
    assert.equal(typeof value, 'string', `locale/${file} meta.${field} must be a string`);
    assert.ok(value.trim().length > 0, `locale/${file} meta.${field} must not be empty (${language})`);
  }
  const detailPath = resolve(root, document.meta.detail);
  assert.ok(detailPath.startsWith(`${resolve(root)}${sep}`), `locale/${file} meta.detail must stay inside the package`);
  const info = await stat(detailPath);
  assert.ok(info.isFile(), `locale/${file} meta.detail points at a missing file: ${document.meta.detail}`);
}

/* --------------------------------------------- no hardcoded account values */

// The five panel fields are configuration, never code: an address or server
// baked into the source would ship one organization's mailbox to every user.
for (const file of await listSourceModules(srcDir)) {
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /chinamobile|cmcc\.|cmss\./iu,
    `${file} hardcodes an organization mail address or server`);
}

/* ---------------------------------------------------------------- build */

const { hostFiles } = await runBuild();

/* ---------------------------------------------------------------- host */

const hostEntry = join(root, 'lib', 'index.js');
const hostBundle = await readFile(hostEntry, 'utf8');
const deferredModules = [];
for (const file of hostFiles) {
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /\b(?:from\s*|import\s*\(\s*)['"]\.[^'"]*\.mjs['"]/u,
    `${file} still resolves a relative .mjs specifier at runtime`);
  // Static imports must always resolve: a missing one fails at plugin load.
  for (const match of text.matchAll(/\bfrom\s*['"](\.[^'"]+)['"]/gu)) {
    const target = resolve(dirname(file), match[1]);
    const info = await stat(target).catch(() => undefined);
    assert.ok(info?.isFile(), `${file} imports a file the build did not emit: ${match[1]}`);
  }
  // A lazy import may legitimately point at a module another worker ships
  // (`src/mail/mailbox.mjs`). It is only tolerated while that source is absent:
  // if the source exists, the build must have emitted it.
  for (const match of text.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gu)) {
    const target = resolve(dirname(file), match[1]);
    if ((await stat(target).catch(() => undefined))?.isFile()) continue;
    const sourceFile = join(srcDir, relative(libDir, target).replace(/\.js$/u, '.mjs'));
    const sourceExists = (await stat(sourceFile).catch(() => undefined))?.isFile();
    assert.ok(!sourceExists, `${file} lazily imports ${match[1]}, but its source exists and was not emitted`);
    deferredModules.push(`${match[1]} (provided by the mailbox worker; source absent in this checkout)`);
  }
}
assert.match(hostBundle, /import\(\s*["']\.\/mail\/mailbox\.js["']\s*\)/u,
  'the mailbox implementation must be imported lazily inside connect(), not at module load');
assert.doesNotMatch(hostBundle, /^\s*import\s[^\n]*mail\/mailbox/mu,
  'src/index.mjs must not import the mailbox module at the top level');

const host = await import(`${pathToFileURL(hostEntry).href}?check=${Date.now()}`);
assert.equal(host.name, 'ecpan-mail', 'the Host artifact must export name = ecpan-mail');
assert.ok(Array.isArray(host.inject), 'the Host artifact must export an inject array');
assert.equal(typeof host.apply, 'function', 'the Host artifact must export apply()');
for (const helper of ['createMailService', 'createMailAccountStore', 'createMailTools', 'registerMailTools', 'publicMailConfig', 'maskMailAddress', 'normalizeMailConfigInput', 'provideMailRemote']) {
  assert.equal(typeof host[helper], 'function', `the Host artifact must export ${helper}()`);
}
assert.deepEqual([...host.MAIL_TOOL_NAMES], [
  'mail_list_folders', 'mail_list_messages', 'mail_read_message', 'mail_search', 'mail_mark_read', 'mail_send',
]);
assert.deepEqual([...host.MAIL_REMOTE_METHODS], ['get', 'save', 'clear', 'status', 'probe']);

// A mailbox that must not be touched: every tool reports the unconfigured state.
const untouchedMailbox = () => {
  throw new Error('the mailbox factory must not be used while no account is configured');
};
const service = host.createMailService({
  mailboxFactory: untouchedMailbox,
  store: { async load() { return undefined; }, async save() {}, async clear() {} },
});
for (const tool of host.createMailTools(service)) {
  const args = tool.name === 'mail_read_message' || tool.name === 'mail_mark_read'
    ? { uid: 1 }
    : tool.name === 'mail_send' ? { to: 'someone@example.com', text: 'hello' } : {};
  const value = await tool.execute(args);
  assert.equal(value?.ok, false, `${tool.name} must not succeed without a configured mailbox`);
  assert.equal(value?.code, 'MAIL_NOT_CONFIGURED', `${tool.name} must report MAIL_NOT_CONFIGURED`);
}

/* -------------------------------------------------------------- client */

const clientFile = join(root, 'lib', 'client.js');
const clientText = await readFile(clientFile, 'utf8');
assert.ok(clientText.includes('window.__ModuleLoader__.load'), 'lib/client.js must use the Web shell module loader');
assert.ok(clientText.includes('sidebar.panellist'),
  'the mailbox page must register a left-navigation row');
assert.ok(clientText.includes('main'),
  'the mailbox page must register its main-region cell');
assert.ok(!clientText.includes('ecpan-cloud.'),
  'mail is independent: the panel must not parasitise a Cloud Space sub-slot');
assert.ok(!/node:(?:fs|path|crypto|os|url)/u.test(clientText), 'the Client artifact must stay browser-safe');

const loaded = [];
const sandbox = {
  window: { __ModuleLoader__: { load(module) { loaded.push(module); } } },
  console,
};
vm.runInNewContext(clientText, sandbox, { filename: 'lib/client.js' });
assert.equal(loaded.length, 1, 'the Client artifact must register exactly one module');
assert.equal(loaded[0].id, manifest.name, 'the Client module id must be the package name');

const reactStub = {
  createElement: () => null,
  Fragment: Symbol('Fragment'),
  useCallback: (fn) => fn,
  useEffect: () => {},
  useId: () => 'id',
  useMemo: (factory) => factory(),
  useRef: (initial) => ({ current: initial }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
};
const zodStub = new Proxy(function zodStub() {}, {
  get: () => zodStub,
  apply: () => zodStub,
});
const client = loaded[0].factory((specifier) => {
  if (specifier === 'react') return reactStub;
  if (specifier === 'zod') return { z: zodStub };
  throw new Error(`the Client artifact required an unexpected module: ${specifier}`);
});

assert.deepEqual([...client.inject], ['remote', 'slots', 'locale'], 'the Client half must inject remote, slots and locale');
assert.equal(typeof client.apply, 'function', 'the Client artifact must export apply()');
// The mailbox lives in the main area, opened from the left navigation (same
// shape as the Cloud Space page) — not on the plugin detail page.
assert.equal(client.MAIL_PAGE_ID, 'ecpan-mail', 'the sidebar row id and the main slot key must be one literal');
assert.equal(client.MAIL_PAGE_ORDER, 13);
assert.equal(typeof client.registerMailPage, 'function', 'the Client artifact must expose the navigation registrar');
assert.equal(client.MAIL_REMOTE?.package, manifest.name, 'the Client Remote must be declared for this package');
const endpoints = Object.keys(client.MAIL_REMOTE.methods).sort();
const expected = host.MAIL_REMOTE_METHODS.map((method) => `${host.MAIL_REMOTE_NAMESPACE}/${method}`).sort();
assert.deepEqual(endpoints, expected, 'the Client Remote endpoints and the Host methods must match one for one');

for (const note of deferredModules) {
  process.stdout.write(`check: note - lazy module not emitted here: ${note}\n`);
}
process.stdout.write('check: manifest, bundle patch, locales, Host tools and the Client artifact are all valid.\n');
