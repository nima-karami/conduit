// What a failed call says is decided in one table, `finality` in packages/protocol/network/result.ts. A comparison
// somewhere else is how one failed answer came to sign a person out or close their agents.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
const table = 'packages/protocol/network/result.ts';
const code = "'(?:signed_out|no_access|remote_off|session_ended)'";
/** Compared with an answer. The state of the sign-in has a `signed_out` of its own and may say so. */
const compared = new RegExp(
  `(?<!state |status )(?:===|!==) ${code}|case ${code}:|\\[[^\\]\\n]*${code}[^\\]\\n]*\\]\\.includes\\(|new Set(?:<NetworkErrorCode>\\(|\\(\\[[^\\]]*${code})`,
  'g',
);

/** How many each file may have. Raise a number only for one that shows something or answers for an authority. */
const allowed: Record<string, number> = {
  // The Cloud answers the sign-in itself: its admission or certificate, a removal, a wrong code.
  'apps/desktop/main/network/index.ts': 3,
  'apps/desktop/main/network/sign-in.ts': 5,
  'packages/client/host/browser-host.ts': 2,
  'packages/protocol/network/cloud-caller.ts': 2,
  'packages/protocol/network/connect-peer.ts': 3,
  'packages/protocol/network/turns.ts': 1,
  'packages/client/pages/connect.tsx': 1,
  'packages/client/pages/continue-as.tsx': 1,
  'packages/client/shell/passkey.ts': 1,
  // They hold a claim until the directory answers, and choose the words for it.
  'packages/client/host/remote-session.ts': 26,
  'packages/client/host/transport.ts': 13,
  'packages/client/terminal/terminal-control.ts': 2,
  // What one request shows. Nothing is closed or forgotten.
  'apps/desktop/main/workbench/remote-localhost.ts': 2,
  'apps/desktop/main/workbench/remote-preview-reader.ts': 1,
  'apps/web/preview.ts': 1,
  'packages/client/dashboard/agents/space-library.ts': 2,
  'packages/client/dashboard/library/refusal.ts': 2,
  'packages/client/dashboard/people/everyone.tsx': 1,
  'packages/client/messages/message-compose.tsx': 1,
  'packages/client/messages/person-message.ts': 1,
  'packages/client/sessions/move-agents.ts': 1,
  'packages/client/sharing/invite-page.tsx': 1,
  'packages/client/web/web-view.tsx': 1,
};

it('only the shared table says what these codes mean', () => {
  const files = execFileSync(
    'git',
    [
      'ls-files',
      '--',
      'apps/desktop',
      'apps/web',
      'packages/client',
      'packages/protocol',
      'packages/workspace',
    ],
    { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
  )
    .split('\n')
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && file !== table);
  const found = Object.fromEntries(
    files.flatMap((file) => {
      const count = readFileSync(join(root, file), 'utf8').match(compared)?.length ?? 0;
      return count ? [[file, count]] : [];
    }),
  );
  expect(found).toEqual(allowed);
});
