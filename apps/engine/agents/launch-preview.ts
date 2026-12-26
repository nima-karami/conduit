import type { AgentRegistry } from '@conduit/workspace/agent-registry';
import { formatCommandLine } from '@conduit/workspace/command-line';
import { adapterFor } from '@conduit/workspace/conduit-mcp/adapters';
import type { DroppedRoot, probeFolder } from '@conduit/workspace/folder-validation';
import { batchGuarded, firstCmdMetachar } from '@conduit/workspace/launch-args';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { LaunchPreviewResult } from '@conduit/workspace/protocol';
import { briefPreviewArgs } from '@conduit/workspace/role-brief';
import { presentRoots } from '@conduit/workspace/session-folders';
import { buildLaunchSpec } from './launch-spec';

/** Runs exactly what `openRepo` + `term:start` will: the root validator, then `buildLaunchSpec`
 *  (mf-new-session plan, Spec staleness §3.2). No cwd-reporting augmentation (D8). */
export async function previewLaunch(
  input: { agentId: unknown; home: unknown; roots: unknown; brief?: unknown },
  deps: {
    registry: AgentRegistry;
    probe: (raw: unknown) => ReturnType<typeof probeFolder>;
    resolveInitialRoots: (
      home: string,
      roots: unknown,
    ) => Promise<{ roots: string[]; missing: string[]; dropped: DroppedRoot[] }>;
    exists: (p: string) => boolean;
    resolveCommand: (command: string) => string | undefined;
    platform: HostPlatform;
    userData: string;
    e2e: boolean;
  },
): Promise<LaunchPreviewResult> {
  const { agentId } = input;
  if (typeof agentId !== 'string' || typeof input.home !== 'string') {
    return { error: 'invalid-request', skippedAddDirRoots: [] };
  }
  const def = agentId === 'shell' ? undefined : deps.registry.get(agentId);
  if (!def && agentId !== 'shell') return { error: 'unknown-launcher', skippedAddDirRoots: [] };
  const probed = await deps.probe(input.home);
  if ('reason' in probed || probed.status !== 'present') {
    return { error: 'home-missing', skippedAddDirRoots: [] };
  }
  const home = probed.stored;
  const initial = await deps.resolveInitialRoots(home, input.roots);
  const plan = buildLaunchSpec({
    def,
    cwd: undefined,
    home,
    homeMissing: false,
    roots: presentRoots({ roots: initial.roots, missingRoots: initial.missing }),
    exists: deps.exists,
    resolveCommand: deps.resolveCommand,
    platform: deps.platform,
  });
  if (!plan.ok) {
    return plan.reason === 'unresolvable'
      ? { error: 'unresolvable', command: plan.command, skippedAddDirRoots: [] }
      : { error: 'home-missing', skippedAddDirRoots: [] };
  }
  const support = def ? adapterFor(def, { e2e: deps.e2e })?.brief : undefined;
  // Same cmd-metachar guard the spawn applies, so the dialog can warn before launch (role brief spec §3.2).
  const briefBlocked =
    support && batchGuarded(deps.platform, plan.spec.command)
      ? firstCmdMetachar(deps.userData)
      : undefined;
  const shown =
    input.brief === true && support && briefBlocked === undefined
      ? { ...plan.spec, args: [...plan.spec.args, ...briefPreviewArgs(support)] }
      : plan.spec;
  const { cwd, command, args } = shown;
  const display = formatCommandLine(shown, deps.platform);
  return {
    cwd,
    command,
    args,
    display,
    skippedAddDirRoots: plan.skippedAddDirRoots,
    ...(briefBlocked !== undefined ? { briefBlocked } : {}),
  };
}
