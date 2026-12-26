// prepublishOnly / pre-push guard: refuse to release without an independent
// acceptance record for the exact commit being released.
//
// The record lives at .git/accept/<sha>.json and is written by the lead agent
// only after an independent verifier has passed. Bypass is explicit only:
// DSH_SKIP_ACCEPT=1.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

if (process.env.DSH_SKIP_ACCEPT === '1') {
  console.log('acceptance: DSH_SKIP_ACCEPT=1 — skipped (explicitly)');
  process.exit(0);
}

let sha = '';
try {
  sha = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
} catch {
  console.error('acceptance: cannot resolve HEAD; refusing to release.');
  process.exit(1);
}

const file = path.join('.git', 'accept', `${sha}.json`);
if (fs.existsSync(file)) {
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record && record.passed === true && record.sha === sha) {
      console.log(`acceptance: ${sha} has a verified acceptance record`);
      process.exit(0);
    }
  } catch { /* fall through to refusal */ }
}

console.error(`acceptance: no verified .git/accept/${sha}.json for this commit — refusing to release.`);
console.error('An independent verifier must inspect this exact commit first; bypass only with DSH_SKIP_ACCEPT=1.');
process.exit(1);
