import { delimiter } from 'node:path';
import type { NetworkResult } from '@conduit/protocol/network/result';
import {
  AGENT_CLIS,
  type AgentCli,
  CLI_BINARIES,
} from '@conduit/workspace/conduit-mcp/install-types';
import { type MachineSetUp, machineSetUp } from '@conduit/workspace/contracts/machine-settings';
import type { MachineOs } from '@conduit/workspace/contracts/machines';
import { agentCliOfLine } from '../conduit-mcp/typed-command';
import { setupLine } from '../network/remote-operations/agent-setup-commands';

const ANSWER_MS = 10_000;
const ASK_AGAIN_MS = 10 * 60_000;
/** Shorter while signed out, because the person is probably signing in right now. */
const SIGNED_OUT_MS = 60_000;
const VERSION_CHARS = 64;

interface AgentProgram {
  /** The engine's own id for the agent, or the program's name when it has none here. */
  readonly cli: string;
  readonly state: 'ready' | 'not_signed_in' | 'not_installed';
  readonly version: string | null;
}

export interface AgentProgramsDeps {
  agents(): readonly { id: string; command: string }[];
  resolve(command: string): string | undefined;
  /** Changes when the program's file does. Null when it can't be read. */
  stamp(file: string): string | null;
  run(file: string, args: readonly string[], limitMs: number): Promise<string | null>;
  exists(file: string): boolean;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  os: MachineOs;
  /** Opens a plain shell and returns its session. */
  openShell(folder: string): Promise<string>;
  /** Resolves once the shell waits for a command; false when it never does. */
  prompted(session: string): Promise<boolean>;
  type(session: string, text: string): boolean;
  isOpen(session: string): boolean;
  close(session: string): Promise<void>;
  /** What `read` returns is different now. */
  changed(): void;
  /** A program that no agent here names is on the machine now: the launchers may lack it. */
  appeared(): void;
  /** For the log: what a search found, to tell a lost PATH from a program that isn't there. */
  note(search: ProgramSearch): void;
  /** For the log: the person is told only that no terminal opened. */
  noteRefused(open: { shell: boolean; prompted: boolean; ms: number }): void;
  now(): number;
}

/** Counts and ids only: the folders themselves name the person. */
export interface ProgramSearch {
  readonly missing: readonly string[];
  /** Windows keeps one name for PATH, but a block can carry two. */
  readonly pathNames: readonly string[];
  readonly pathFolders: number;
  readonly pathFoldersInHome: number;
}

interface SetupTerminal {
  /** Null until its command is typed. */
  session: string | null;
  /** Everyone who waits for it: it is given up only when none of them may have it any more. */
  readonly askers: Set<() => boolean>;
  readonly opened: Promise<NetworkResult<{ session: string }>>;
}

interface Known {
  readonly stamp: string | null;
  readonly version: string | null;
  readonly versionAt: number;
  readonly signedIn: boolean;
  readonly signedInAt: number;
}

const versionIn = (output: string | null): string | null =>
  output?.match(/(?<![\d.])\d+\.\d+(?:[.\w+-]*\w)?/)?.[0].slice(0, VERSION_CHARS) ?? null;

export function createAgentPrograms(deps: AgentProgramsDeps) {
  const known = new Map<string, Known>();
  const waiting = new Set<string>();
  /** One for each program and step. */
  const terminals = new Map<string, SetupTerminal>();
  let last: Promise<void> = Promise.resolve();
  let noted = '';
  const reported = new Set<string>();

  function noteSearch(programs: readonly AgentProgram[]) {
    const missing = programs.filter((one) => one.state === 'not_installed').map(({ cli }) => cli);
    const pathNames = Object.keys(deps.env).filter((name) => name.toUpperCase() === 'PATH');
    const folders = (deps.env[pathNames[0] ?? 'PATH'] ?? '').split(delimiter).filter(Boolean);
    const home = deps.home.toLowerCase();
    const search = {
      missing,
      pathNames,
      pathFolders: folders.length,
      pathFoldersInHome: folders.filter((folder) => folder.toLowerCase().startsWith(home)).length,
    };
    const key = JSON.stringify(search);
    if (key === noted) return;
    noted = key;
    deps.note(search);
  }

  /** False only when the program says so itself. Asking never costs anything or signs anyone in or out. */
  async function isSignedIn(cli: AgentCli, file: string): Promise<boolean> {
    if (cli === 'codex')
      return !/^not logged in/im.test((await deps.run(file, ['login', 'status'], ANSWER_MS)) ?? '');
    // The others can't say without reaching their own servers.
    if (cli !== 'claude') return true;
    const config = `${deps.env.CLAUDE_CONFIG_DIR ?? deps.home}/.claude.json`;
    // Asking would make Claude's first-run files.
    if (!deps.exists(config))
      return Boolean(deps.env.ANTHROPIC_API_KEY || deps.env.ANTHROPIC_AUTH_TOKEN);
    // An older Claude has no such command and would take the words for a prompt.
    const help = await deps.run(file, ['auth', '--help'], ANSWER_MS);
    if (!/^\s+status\b/m.test(help ?? '')) return true;
    const answer = await deps.run(file, ['auth', 'status'], ANSWER_MS);
    return !/"loggedIn"\s*:\s*false/.test(answer ?? '');
  }

  async function ask(cli: AgentCli, file: string, stamp: string | null) {
    const before = known.get(file);
    const keep =
      before !== undefined &&
      before.stamp === stamp &&
      (before.version !== null || deps.now() - before.versionAt < ASK_AGAIN_MS);
    const version = keep
      ? before.version
      : versionIn(await deps.run(file, ['--version'], ANSWER_MS));
    const versionAt = keep ? before.versionAt : deps.now();
    const signedIn = await isSignedIn(cli, file);
    known.set(file, { stamp, version, versionAt, signedIn, signedInAt: deps.now() });
    if (before?.version !== version || before.signedIn !== signedIn) deps.changed();
  }

  function look(cli: AgentCli, file: string): Known | undefined {
    const stamp = deps.stamp(file);
    const now = known.get(file);
    const due =
      now === undefined ||
      now.stamp !== stamp ||
      deps.now() - now.signedInAt >= (now.signedIn ? ASK_AGAIN_MS : SIGNED_OUT_MS);
    if (due && !waiting.has(file)) {
      waiting.add(file);
      const next = () => ask(cli, file, stamp).finally(() => waiting.delete(file));
      last = last.then(next, next);
    }
    return now;
  }

  function describe(id: string, cli: AgentCli | null, file: string | undefined): AgentProgram {
    if (file === undefined) return { cli: id, state: 'not_installed', version: null };
    const now = cli === null ? undefined : look(cli, file);
    return {
      cli: id,
      state: now?.signedIn === false ? 'not_signed_in' : 'ready',
      version: now?.version ?? null,
    };
  }
  // Quoted, so a folder with a space in its name stays one word.
  const programOf = (command: string) => agentCliOfLine(`"${command}"`);
  const fileOf = (cli: AgentCli) =>
    CLI_BINARIES[cli].map((name) => deps.resolve(name)).find((file) => file !== undefined);

  function openTerminal(line: string, failed: () => void): SetupTerminal {
    const askers = new Set<() => boolean>();
    async function open(): Promise<NetworkResult<{ session: string }>> {
      const from = deps.now();
      const refused = (shell: boolean, prompted: boolean) =>
        deps.noteRefused({ shell, prompted, ms: deps.now() - from });
      const session = await deps.openShell(deps.home).catch(() => null);
      if (session === null) {
        refused(false, false);
        return { ok: false, error: 'conflict' };
      }
      const prompted = await deps.prompted(session).catch(() => false);
      const may = [...askers].some((allowed) => allowed());
      if (prompted && may && deps.type(session, line)) {
        terminal.session = session;
        return { ok: true, value: { session } };
      }
      refused(true, prompted);
      await deps.close(session);
      return { ok: false, error: may ? 'conflict' : 'no_access' };
    }
    const opened = open().then((result) => {
      if (!result.ok) failed();
      return result;
    });
    const terminal: SetupTerminal = { session: null, askers, opened };
    return terminal;
  }

  return {
    /** Answers at once with what is known, and finds out the rest behind it. */
    read(): AgentProgram[] {
      const agents = deps
        .agents()
        .map((agent) => ({ ...agent, program: programOf(agent.command) }));
      const present = new Set(agents.map(({ program }) => program));
      const others = AGENT_CLIS.filter((cli) => !present.has(cli)).map((cli) => ({
        cli,
        file: fileOf(cli),
      }));
      const found = [
        ...agents.map(({ id, command, program }) => describe(id, program, deps.resolve(command))),
        ...others.map(({ cli, file }) => describe(cli, cli, file)),
      ];
      const fresh = others.flatMap(({ file }) => (file && !reported.has(file) ? [file] : []));
      for (const file of fresh) reported.add(file);
      if (fresh.length > 0) deps.appeared();
      noteSearch(found);
      return found;
    },

    /** `allowed` says whether whoever asks still may: a shell can take seconds to show its prompt. */
    async setUp(
      request: MachineSetUp,
      allowed: () => boolean,
    ): Promise<NetworkResult<{ session: string }>> {
      const parsed = machineSetUp.safeParse(request);
      if (!parsed.success) return { ok: false, error: 'invalid' };
      const { cli: id, step } = parsed.data;
      const agent = deps.agents().find((entry) => entry.id === id);
      const program = agent
        ? programOf(agent.command)
        : (AGENT_CLIS.find((cli) => cli === id) ?? null);
      if (program === null) return { ok: false, error: 'invalid' };
      const line = setupLine(program, deps.os, step, deps.resolve);
      const key = `${program} ${step}`;
      let terminal = terminals.get(key);
      if (!terminal || (terminal.session !== null && !deps.isOpen(terminal.session))) {
        terminal = openTerminal(line, () => {
          if (terminals.get(key) === terminal) terminals.delete(key);
        });
        terminals.set(key, terminal);
      }
      terminal.askers.add(allowed);
      const opened = await terminal.opened;
      terminal.askers.delete(allowed);
      return allowed() ? opened : { ok: false, error: 'no_access' };
    },
  };
}
