import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CALL_RULES } from '@conduit/workspace/contracts/host-rules';
import { describe, expect, it } from 'vitest';
import { isProductionSource } from '../helpers/production-source';

/**
 * herdr-core 0.1.16 reaches the network only through `hc update`, `hc machine add|update` and
 * `--on <machine>` (release server and the user's own ssh hosts; audit 2026-11-02). Conduit must
 * never run them, so hc stays offline under Conduit.
 */
const ROOT = join(__dirname, '../..');
const DIRS = [
  'packages/runtime',
  'packages/node-support',
  'apps/engine',
  'packages/workspace',
  'packages/git',
  'packages/workspace/workbench',
  'packages/client',
  'apps/desktop/main',
  'apps/desktop/preload',
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return d.name === 'contracts' ? [] : sources(p);
    return isProductionSource(d.name) ? [p] : [];
  });
}

/** The files that name Conduit's own calls to a machine in a person's network. These never reach hc. */
const OWN_FILES = new Set([
  'apps/desktop/main/network/electron-network.ts',
  'apps/engine/network/access/access-check.ts',
  'apps/engine/network/session/accept.ts',
  'apps/engine/network/session/dispatch.ts',
  'apps/engine/network/session/lifecycle.ts',
  'apps/engine/network/session/machine-settings.ts',
  'apps/engine/workbench/audience.ts',
  'apps/engine/workbench/config/config-part.ts',
  'apps/engine/workbench/git/repository.ts',
  'apps/engine/workbench/host.ts',
  'apps/engine/workbench/lsp/window-lsp.ts',
  'apps/engine/workbench/refusals.ts',
  'apps/engine/workbench/sessions/sessions-part.ts',
  'packages/client/host/remote-session.ts',
  'packages/client/host/transport.ts',
]);
const OWN_NAMES = new Set(Object.keys(CALL_RULES).filter((name) => name.startsWith('machine.')));

function hcMachineCalls(file: string, text: string): string[] {
  // Asked of hc, even a name of ours is hc's own command.
  const asked = text.match(/hc\w*\)?\s*[?!]?\.\s*\w+(<[^>]*>)?\(\s*['"`]machine\.\w+['"`]/gi) ?? [];
  const named = [...text.matchAll(/['"`](machine\.[a-zA-Z]+)['"`]/g)].map((m) => m[1]);
  return [...asked, ...named.filter((name) => !OWN_FILES.has(file) || !OWN_NAMES.has(name))];
}

describe('hc stays offline under Conduit', () => {
  it('no code runs hc update, hc machine or --on', () => {
    const offenders: string[] = [];
    for (const dir of DIRS)
      for (const file of sources(join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        // An hc argv starts with its subcommand: ['update', …] / ['machine', …].
        if (/(?<![\w$])\[\s*['"`](update|machine)['"`]/.test(text))
          offenders.push(`${relative(ROOT, file)}: update/machine argv`);
        if (/['"`]--on['"`]/.test(text)) offenders.push(`${relative(ROOT, file)}: --on`);
        const name = relative(ROOT, file).replaceAll('\\', '/');
        if (hcMachineCalls(name, text).length) offenders.push(`${name}: machine.* RPC`);
      }
    expect(offenders).toEqual([]);
  });

  it('tells what hc is asked from the names of our own calls', () => {
    const [ours] = OWN_FILES;
    expect(hcMachineCalls(ours, "deps.hc.call('machine.update', {})")).toHaveLength(1);
    expect(hcMachineCalls(ours, "this.hcClient.call('machine.settings')")).toHaveLength(1);
    expect(hcMachineCalls(ours, "const method = 'machine.add';")).toEqual(['machine.add']);
    expect(hcMachineCalls(ours, "if (call === 'machine.update') return")).toEqual([]);
    const client = "client.call('machine.update' as never, {})";
    expect(hcMachineCalls('apps/engine/cli/engine.ts', client)).toHaveLength(1);
  });
});
