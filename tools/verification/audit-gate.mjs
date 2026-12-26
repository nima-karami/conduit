// The `npm run audit` gate: fail on any high or critical advisory, except an owner-approved,
// dev-only, expiring exception in audit-exceptions.json. Rules live in tools/verification/audit-policy.mjs.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { judgeAudit } from './audit-policy.mjs';

function auditJson(cwd, args) {
  try {
    return JSON.parse(execSync(`npm audit --json ${args.join(' ')}`, { cwd, encoding: 'utf8' }));
  } catch (err) {
    // npm audit exits non-zero whenever it finds anything; its JSON is still on stdout.
    if (err.stdout) return JSON.parse(err.stdout);
    throw err;
  }
}

const allowlist = JSON.parse(readFileSync('audit-exceptions.json', 'utf8')).exceptions;
const latest = {};
for (const entry of allowlist) {
  latest[entry.package] = execSync(`npm view ${entry.package} version`, {
    encoding: 'utf8',
  }).trim();
}

let failed = false;
for (const folder of ['.', 'tools/storybook']) {
  const { failures, allowed } = judgeAudit({
    full: auditJson(folder, []),
    prod: auditJson(folder, ['--omit=dev']),
    allowlist,
    latest,
    today: new Date().toISOString().slice(0, 10),
  });

  for (const line of allowed) console.log(`[${folder}] ⚠ allowed by exception: ${line}`);
  for (const line of failures) console.error(`[${folder}] ✖ ${line}`);
  if (failures.length > 0) failed = true;
  else console.log(`[${folder}] audit: no high or critical advisories outside approved exceptions`);
}
process.exitCode = failed ? 1 : 0;
