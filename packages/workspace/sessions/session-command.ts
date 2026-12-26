// Node-free: the renderer imports commandLabel for card labels and the tools dialog.

import { id as networkId } from '@conduit/protocol/network/result';
import { type AgentRegistry, RESERVED_AGENT_ID_PREFIX } from '../agents/agent-registry';
import { commandLeaf } from '../agents/launch-args';
import { modelArgsFor } from '../conduit-mcp/adapters';
import type { AgentDefinition, Session, SessionCommand, SessionOpener } from '../types';

/** Never registered; the reserved prefix keeps agents.json from shadowing it. */
export const COMMAND_AGENT_ID = `${RESERVED_AGENT_ID_PREFIX}command`;
export const MAX_COMMAND_BYTES = 1024;
export const MAX_ARGS = 64;
export const MAX_ARGS_BYTES = 8 * 1024;

const utf8 = new TextEncoder();
const bytes = (s: string): number => utf8.encode(s).length;

/** commandLeaf(c.command); the default label (spec D2). */
export function commandLabel(c: SessionCommand): string {
  return commandLeaf(c.command);
}

export function commandDef(c: SessionCommand): AgentDefinition {
  return {
    id: COMMAND_AGENT_ID,
    label: commandLabel(c),
    command: c.command,
    args: [...c.args],
    icon: 'terminal',
    color: 'green',
    cwdStrategy: 'workspaceFolder',
  };
}

/** The one launch seam (spec §3.3): commandDef for a command session, else registry.get(agentId). */
export function effectiveDef(
  s: Pick<Session, 'agentId' | 'command' | 'model'>,
  registry: Pick<AgentRegistry, 'get'>,
): AgentDefinition | undefined {
  const def =
    s.agentId === COMMAND_AGENT_ID
      ? s.command
        ? commandDef(s.command)
        : undefined
      : registry.get(s.agentId);
  // Re-checked here: the persisted value is only as trusted as the file it came from.
  const model = s.model === undefined ? undefined : coerceModel(s.model);
  if (!def || model === undefined) return def;
  // A program whose CLI has no model flag launches without the model, not refused.
  const flags = modelArgsFor(def, model) ?? [];
  return { ...def, args: [...def.args, ...flags] };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const MAX_MODEL_CHARS = 64;
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/** A model name safe as one argv entry; a dash-led or spaced value could read as another flag. */
export function coerceModel(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > MAX_MODEL_CHARS || !MODEL_SHAPE.test(v)) return undefined;
  return v;
}

export function coerceSessionCommand(v: unknown): SessionCommand | undefined {
  if (!isRecord(v)) return undefined;
  const { command, args } = v;
  if (typeof command !== 'string' || command.length === 0 || bytes(command) > MAX_COMMAND_BYTES)
    return undefined;
  if (!Array.isArray(args) || args.length > MAX_ARGS) return undefined;
  let total = 0;
  for (const a of args) {
    if (typeof a !== 'string') return undefined;
    total += bytes(a);
  }
  if (total > MAX_ARGS_BYTES) return undefined;
  return { command, args: [...args] };
}

/** A local opener only: any machineId on the input is ignored, so an app can never name a remote one. */
export function coerceLocalOpenedBy(v: unknown): SessionOpener | undefined {
  if (!isRecord(v)) return undefined;
  const { handle, sessionId } = v;
  if (typeof handle !== 'string' || typeof sessionId !== 'string') return undefined;
  return { handle, sessionId };
}

export function coerceOpenedBy(v: unknown): SessionOpener | undefined {
  if (!isRecord(v)) return undefined;
  const { handle, machineId } = v;
  if (typeof handle !== 'string') return undefined;
  if (machineId === undefined) return coerceLocalOpenedBy(v);
  // A remote opener's machine is what makes its handle unique; a malformed one must drop the
  // opener, never leave a remote opener reading as a local one.
  if (typeof machineId !== 'string') return undefined;
  if (!/^m-[0-9a-f]{8}$/.test(machineId) && !networkId.safeParse(machineId).success)
    return undefined;
  // A remote lead has no session here, so no sessionId is carried over from the record.
  return { handle, machineId };
}
