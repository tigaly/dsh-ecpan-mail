#!/usr/bin/env node
/**
 * Build for `@tigaly/dsh-ecpan-mail`.
 *
 * Two artifacts, no bundler dependency (this package ships only its runtime
 * mail dependencies):
 *
 * 1. `lib/**\/*.js` — the Host half, a one-to-one transpile of `src/**\/*.mjs`
 *    where relative `.mjs` specifiers become `.js`. Node imports the result
 *    directly; `src/client/**` is skipped because the browser half is emitted as
 *    a single artifact instead of as importable modules.
 * 2. `lib/client.js` — the Web artifact in the Web shell's
 *    `window.__ModuleLoader__.load({ id, factory })` format. The Client sources
 *    are written in a deliberately small ESM subset (single-line named imports,
 *    `export` declarations, optional `export { ... } from`), which this script
 *    inlines into one factory; React and Zod stay `require(...)` calls served by
 *    the shell's module table, exactly like the sibling Cloud Space plugins.
 *
 * Anything outside that subset fails the build loudly instead of producing a
 * broken artifact.
 */

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');
const clientDir = join(srcDir, 'client');
const libDir = join(root, 'lib');
const clientEntry = join(clientDir, 'index.mjs');

const HOST_SPECIFIER = /\b(from\s*|import\s*\(\s*)(['"])([^'"]+)\2/g;

/** Rewrite relative `.mjs` specifiers to the emitted `.js` files. */
function rewriteHostSpecifiers(label, source) {
  return source.replace(HOST_SPECIFIER, (full, lead, quote, specifier) => {
    if (specifier.startsWith('.') && specifier.endsWith('.mjs')) {
      return `${lead}${quote}${specifier.slice(0, -'mjs'.length)}js${quote}`;
    }
    return full;
  });
}

async function listModules(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listModules(full)));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(full);
  }
  return files.sort();
}

/* ------------------------------------------------------- client bundler */

const IMPORT_RE = /^[ \t]*import\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s+from\s+(['"])([^'"]+)\2\s*;?[ \t]*$/gm;
const EXPORT_FROM_RE = /^[ \t]*export\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2\s*;?[ \t]*$/gm;
const EXPORT_LOCAL_RE = /^[ \t]*export\s*\{([^}]*)\}\s*;?[ \t]*$/gm;
const EXPORT_DECL_RE = /^[ \t]*export\s+(async\s+function|function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
const SPECIFIER_RE = /\bfrom\s*(['"])([^'"]+)\1|\bimport\s*\(\s*(['"])([^'"]+)\3\s*\)/g;
const REMAINING_IMPORT = /^[ \t]*import[ \t]/m;
const REMAINING_EXPORT = /^[ \t]*export[ \t]/m;

function moduleIdOf(file) {
  return relative(clientDir, file).split(sep).join('/');
}

function resolveClientSpecifier(fromId, specifier) {
  return posix.normalize(posix.join(posix.dirname(fromId), specifier));
}

/** Parse `a`, `b as c` binding lists. */
function parseBindings(list, label) {
  return list
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(entry);
      if (match === null) throw new Error(`${label}: unsupported binding "${entry}"`);
      return { local: match[1], alias: match[2] };
    });
}

function destructure(list, label) {
  return parseBindings(list, label)
    .map(({ local, alias }) => (alias === undefined ? local : `${local}: ${alias}`))
    .join(', ');
}

function transformClientModule(id, source) {
  const exported = [];
  const declared = new Set();
  let code = source;

  // Imports first, so a re-export of an already imported name does not declare
  // the same binding twice.
  code = code.replace(IMPORT_RE, (full, bindings, quote, specifier) => {
    if (bindings.startsWith('{')) {
      const inner = bindings.slice(1, -1);
      for (const { local, alias } of parseBindings(inner, `${id} import`)) declared.add(alias ?? local);
      const target = specifier.startsWith('.') ? resolveClientSpecifier(id, specifier) : specifier;
      return `const { ${destructure(inner, `${id} import`)} } = __require(${JSON.stringify(target)});`;
    }
    throw new Error(
      `${id}: default import "${bindings}" from "${specifier}" is not supported; use named imports so the shell module table resolves them`,
    );
  });

  // A re-export becomes a local binding (when that name is not already bound)
  // plus an export of the same value.
  code = code.replace(EXPORT_FROM_RE, (full, list, quote, specifier) => {
    if (!specifier.startsWith('.')) {
      throw new Error(`${id}: re-exporting from the bare module "${specifier}" is not supported`);
    }
    const target = resolveClientSpecifier(id, specifier);
    const bindings = parseBindings(list, `${id} export`);
    const missing = [];
    for (const binding of bindings) {
      const name = binding.alias ?? binding.local;
      exported.push({ name, local: name });
      if (declared.has(name)) continue;
      declared.add(name);
      missing.push(binding.local === name ? name : `${binding.local}: ${name}`);
    }
    if (missing.length === 0) return '';
    return `const { ${missing.join(', ')} } = __require(${JSON.stringify(target)});`;
  });

  code = code.replace(EXPORT_DECL_RE, (full, kind, exportedName) => {
    exported.push({ name: exportedName, local: exportedName });
    return full.replace(/^[ \t]*export[ \t]+/, '');
  });

  code = code.replace(EXPORT_LOCAL_RE, (full, list) => {
    for (const { local, alias } of parseBindings(list, `${id} export`)) {
      exported.push({ name: alias ?? local, local });
    }
    return '';
  });

  if (REMAINING_IMPORT.test(code)) throw new Error(`${id}: unsupported import syntax remains`);
  if (REMAINING_EXPORT.test(code)) throw new Error(`${id}: unsupported export syntax remains`);

  return { id, code, exported };
}

async function collectClientModules(entryFile) {
  const modules = new Map();
  const queue = [entryFile];
  while (queue.length > 0) {
    const file = resolve(queue.pop());
    const id = moduleIdOf(file);
    if (modules.has(id)) continue;
    const source = await readFile(file, 'utf8');
    modules.set(id, { file, source });
    const specifiers = [...source.matchAll(SPECIFIER_RE)]
      .map((match) => match[2] ?? match[4])
      .filter((specifier) => typeof specifier === 'string' && specifier.startsWith('.'));
    for (const specifier of specifiers) {
      queue.push(resolve(dirname(file), specifier));
    }
  }
  return modules;
}

function exportsLiteral(exported) {
  if (exported.length === 0) return '{}';
  const seen = new Set();
  const parts = [];
  for (const { name, local } of exported) {
    if (seen.has(name)) continue;
    seen.add(name);
    parts.push(name === local ? name : `${name}: ${local}`);
  }
  return `{ ${parts.join(', ')} }`;
}

function renderClientArtifact(packageName, entryId, modules) {
  const blocks = [];
  for (const [id, { code, exported }] of modules) {
    blocks.push(
      `    __modules[${JSON.stringify(id)}] = function (module, __require) {\n${code}\n      module.exports = ${exportsLiteral(exported)};\n    };`,
    );
  }
  return [
    'window.__ModuleLoader__.load({',
    `  id: ${JSON.stringify(packageName)},`,
    '  factory(require) {',
    '    const __modules = Object.create(null);',
    '    const __cache = Object.create(null);',
    '    function __require(specifier) {',
    '      const factory = __modules[specifier];',
    '      if (factory === undefined) return require(specifier);',
    '      const cached = __cache[specifier];',
    '      if (cached !== undefined) return cached.exports;',
    '      const module = { exports: {} };',
    '      __cache[specifier] = module;',
    '      factory(module, __require);',
    '      return module.exports;',
    '    }',
    ...blocks,
    `    return __require(${JSON.stringify(entryId)});`,
    '  },',
    '});',
    '',
  ].join('\n');
}

/* ------------------------------------------------------------ the build */

/**
 * Build both artifacts. Exported so `scripts/check.mjs` can guarantee the
 * artifacts it validates are the ones this source produces.
 * @returns {Promise<{ hostFiles: string[], clientFile: string }>}
 */
export async function runBuild() {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

  await rm(libDir, { recursive: true, force: true });
  await mkdir(libDir, { recursive: true });

  const hostFiles = [];
  for (const file of await listModules(srcDir)) {
    const relativePath = relative(srcDir, file).split(sep).join('/');
    if (relativePath.startsWith('client/')) continue;
    const target = join(libDir, relativePath.replace(/\.mjs$/, '.js'));
    const source = await readFile(file, 'utf8');
    const rewritten = rewriteHostSpecifiers(relativePath, source);
    if (/\b(from\s*|import\s*\(\s*)['"]\.[^'"]*\.mjs['"]/.test(rewritten)) {
      throw new Error(`${relativePath}: a relative .mjs specifier survived the rewrite`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, rewritten, 'utf8');
    hostFiles.push(target);
  }

  const clientModules = await collectClientModules(clientEntry);
  const transformed = new Map();
  for (const [id, { source }] of clientModules) {
    transformed.set(id, transformClientModule(id, source));
  }
  const clientFile = join(libDir, 'client.js');
  await writeFile(clientFile, renderClientArtifact(manifest.name, moduleIdOf(clientEntry), transformed), 'utf8');

  // The Host artifact must be importable by plain Node right now; a broken
  // relative edge is a load failure in the profile, not at publish time.
  const hostEntry = join(libDir, 'index.js');
  const loaded = await import(`${pathToFileURL(hostEntry).href}?build=${Date.now()}`);
  if (typeof loaded.apply !== 'function' || loaded.name !== 'ecpan-mail') {
    throw new Error('lib/index.js did not export the ecpan-mail plugin');
  }
  const clientSize = (await stat(clientFile)).size;
  if (clientSize === 0) throw new Error('lib/client.js is empty');

  return { hostFiles, clientFile };
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const { hostFiles, clientFile } = await runBuild();
  process.stdout.write(`build: wrote ${hostFiles.length} host module(s) and ${relative(root, clientFile)}\n`);
}
