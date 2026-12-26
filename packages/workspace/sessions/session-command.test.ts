import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../agents/agent-registry';
import type { AgentDefinition } from '../types';
import {
  COMMAND_AGENT_ID,
  coerceLocalOpenedBy,
  coerceModel,
  coerceOpenedBy,
  coerceSessionCommand,
  commandDef,
  commandLabel,
  effectiveDef,
  MAX_ARGS,
  MAX_ARGS_BYTES,
  MAX_COMMAND_BYTES,
} from './session-command';

const claude: AgentDefinition = {
  id: 'claude',
  label: 'Claude Code',
  command: 'claude',
  args: [],
  icon: 'sparkle',
  color: 'terminal.ansiMagenta',
  cwdStrategy: 'workspaceFolder',
};
const defs: Record<string, AgentDefinition> = { claude };
const registry = { get: (id: string) => defs[id] };

describe('session-command', () => {
  it('the command id is in the reserved namespace the registry refuses', () => {
    expect(COMMAND_AGENT_ID).toBe('conduit:command');
    expect(AgentRegistry.isValid(commandDef({ command: 'node', args: [] }))).toBe(false);
  });

  it('effectiveDef of a registered session is registry.get', () => {
    expect(effectiveDef({ agentId: 'claude' }, registry)).toBe(claude);
    expect(effectiveDef({ agentId: 'nope' }, registry)).toBeUndefined();
  });

  it('effectiveDef of a command session is commandDef, never registry', () => {
    const reg = { get: (id: string) => (id === COMMAND_AGENT_ID ? claude : undefined) };
    const d = effectiveDef(
      {
        agentId: COMMAND_AGENT_ID,
        command: { command: '/usr/bin/cursor-agent', args: ['-p', 'x'] },
      },
      reg,
    );
    expect(d).toEqual({
      id: COMMAND_AGENT_ID,
      label: 'cursor-agent',
      command: '/usr/bin/cursor-agent',
      args: ['-p', 'x'],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    });
  });

  it('effectiveDef of a command session without command is undefined', () => {
    expect(effectiveDef({ agentId: COMMAND_AGENT_ID }, { get: () => claude })).toBeUndefined();
  });

  it('commandDef args are a copy', () => {
    const c = { command: 'node', args: ['a'] };
    const d = commandDef(c);
    d.args.push('b');
    expect(c.args).toEqual(['a']);
  });

  it('commandLabel is the command leaf', () => {
    expect(commandLabel({ command: '/usr/bin/cursor-agent', args: [] })).toBe('cursor-agent');
    expect(commandLabel({ command: 'node', args: [] })).toBe('node');
  });

  it('coerceSessionCommand', () => {
    expect(coerceSessionCommand({ command: 'node', args: ['-e', 'x'] })).toEqual({
      command: 'node',
      args: ['-e', 'x'],
    });
    expect(coerceSessionCommand({ command: '', args: [] })).toBeUndefined();
    expect(
      coerceSessionCommand({ command: 'a'.repeat(MAX_COMMAND_BYTES), args: [] }),
    ).toBeDefined();
    expect(
      coerceSessionCommand({ command: 'a'.repeat(MAX_COMMAND_BYTES + 1), args: [] }),
    ).toBeUndefined();
    // Bytes, not chars: 512 two-byte chars is 1024 bytes, 513 is over.
    expect(coerceSessionCommand({ command: 'é'.repeat(512), args: [] })).toBeDefined();
    expect(coerceSessionCommand({ command: 'é'.repeat(513), args: [] })).toBeUndefined();
    expect(coerceSessionCommand({ command: 'n', args: Array(MAX_ARGS).fill('a') })).toBeDefined();
    expect(
      coerceSessionCommand({ command: 'n', args: Array(MAX_ARGS + 1).fill('a') }),
    ).toBeUndefined();
    expect(
      coerceSessionCommand({ command: 'n', args: ['a'.repeat(MAX_ARGS_BYTES)] }),
    ).toBeDefined();
    expect(
      coerceSessionCommand({
        command: 'n',
        args: ['a'.repeat(MAX_ARGS_BYTES / 2), 'a'.repeat(MAX_ARGS_BYTES / 2 + 1)],
      }),
    ).toBeUndefined();
    expect(coerceSessionCommand({ command: 'n', args: ['a', 1] })).toBeUndefined();
    expect(coerceSessionCommand({ command: 'n' })).toBeUndefined();
    expect(coerceSessionCommand({ command: 3, args: [] })).toBeUndefined();
    expect(coerceSessionCommand(null)).toBeUndefined();
    expect(coerceSessionCommand('node')).toBeUndefined();
  });

  it('coerceSessionCommand returns a fresh copy without extra keys', () => {
    const src = { command: 'n', args: ['a'], extra: 1 };
    const out = coerceSessionCommand(src);
    expect(out).toEqual({ command: 'n', args: ['a'] });
    out?.args.push('b');
    expect(src.args).toEqual(['a']);
  });

  it('coerceOpenedBy keeps an opener from the network, so its parent survives a restart', () => {
    const opener = { handle: 'yecil1zf27c', machineId: '11111111-1111-4111-8111-111111111111' };
    expect(coerceOpenedBy(opener)).toEqual(opener);
  });

  it('coerceOpenedBy requires both strings', () => {
    expect(coerceOpenedBy({ handle: 'claude-1', sessionId: 's1' })).toEqual({
      handle: 'claude-1',
      sessionId: 's1',
    });
    expect(coerceOpenedBy({ handle: 'claude-1' })).toBeUndefined();
    expect(coerceOpenedBy({ handle: 1, sessionId: 's1' })).toBeUndefined();
    expect(coerceOpenedBy(null)).toBeUndefined();
    // A remote opener has no local session: the machine is what it is named by.
    expect(
      coerceOpenedBy({ handle: 'claude-3', sessionId: 's1', machineId: 'm-0000000a' }),
    ).toEqual({
      handle: 'claude-3',
      machineId: 'm-0000000a',
    });
    expect(coerceOpenedBy({ handle: 'claude-3', machineId: 'm-0000000a' })).toEqual({
      handle: 'claude-3',
      machineId: 'm-0000000a',
    });
    expect(
      coerceLocalOpenedBy({ handle: 'claude-3', sessionId: 's1', machineId: 'm-0000000a' }),
    ).toEqual({ handle: 'claude-3', sessionId: 's1' });
    // A machineId that is present but not a machine id must drop the opener, never make it local.
    expect(
      coerceOpenedBy({ handle: 'claude-3', sessionId: 's1', machineId: 'm-zz' }),
    ).toBeUndefined();
    expect(coerceOpenedBy({ handle: 'claude-3', sessionId: 's1', machineId: 7 })).toBeUndefined();
    expect(
      coerceOpenedBy({ handle: 'claude-3', sessionId: 's1', machineId: null }),
    ).toBeUndefined();
    expect(coerceOpenedBy({ handle: 'claude-3', sessionId: 's1' })).toEqual({
      handle: 'claude-3',
      sessionId: 's1',
    });
    expect(coerceOpenedBy([])).toBeUndefined();
  });
});

describe('session model (CON-148)', () => {
  it('coerceModel keeps a plain model name and refuses anything else', () => {
    expect(coerceModel('gpt-6.1-terra')).toBe('gpt-6.1-terra');
    expect(coerceModel('openai/o3:high')).toBe('openai/o3:high');
    expect(coerceModel('')).toBeUndefined();
    expect(coerceModel('a b')).toBeUndefined();
    expect(coerceModel('-m')).toBeUndefined();
    expect(coerceModel('a&b')).toBeUndefined();
    expect(coerceModel('x'.repeat(65))).toBeUndefined();
    expect(coerceModel(3)).toBeUndefined();
  });

  it('effectiveDef adds the adapter model flags to the agent args and leaves the registry def alone', () => {
    const d = effectiveDef({ agentId: 'claude', model: 'opus' }, registry);
    expect(d?.args).toEqual(['--model', 'opus']);
    expect(claude.args).toEqual([]);
    expect(effectiveDef({ agentId: 'claude' }, registry)).toBe(claude);
  });

  it('effectiveDef ignores a model on a command session', () => {
    const reg = { get: () => undefined };
    const d = effectiveDef(
      { agentId: COMMAND_AGENT_ID, command: { command: 'node', args: [] }, model: 'x' },
      reg,
    );
    expect(d?.args).toEqual([]);
  });

  it('effectiveDef adds no flag for a stored model that fails coerceModel', () => {
    expect(effectiveDef({ agentId: 'claude', model: '--x y' }, registry)?.args).toEqual([]);
    expect(effectiveDef({ agentId: 'claude', model: '' }, registry)?.args).toEqual([]);
  });
});
