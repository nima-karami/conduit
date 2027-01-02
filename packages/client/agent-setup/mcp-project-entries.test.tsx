// @vitest-environment jsdom
import type { CliInstallStatus } from '@conduit/workspace/conduit-mcp/install-types';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { McpProjectEntries } from './mcp-project-entries';

const path = '/work/app';

async function mount(entries: NonNullable<CliInstallStatus['project']>['entries']) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const remove = vi.fn(async () => ({ ok: true }) as const);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  await act(async () =>
    root.render(
      <McpProjectEntries
        projectPath={path}
        onAct={remove}
        status={{
          clis: [
            {
              cli: 'claude',
              project: { entries },
            },
          ],
        }}
      />,
    ),
  );
  return { host, remove };
}

it('does not offer to install for a project without entries', async () => {
  const { host } = await mount([]);
  expect(host.querySelector('button')).toBeNull();
});

it('removes an existing project entry in its own scope', async () => {
  const { host, remove } = await mount([
    { scope: 'local', state: 'ours', path: '/home/me/.claude.json' },
    { scope: 'project', state: 'conflict', path: '/work/app/.mcp.json' },
  ]);
  const buttons = host.querySelectorAll('button');
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0].click());
  expect(remove).toHaveBeenCalledWith({
    action: 'remove',
    cli: 'claude',
    entryScope: 'local',
    path,
  });
});
