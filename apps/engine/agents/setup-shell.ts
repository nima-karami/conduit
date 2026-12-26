import type { RuntimeEvent } from '@conduit/workspace/contracts/terminal-runtime';

/** A shell can print a greeting some time before its prompt. */
const QUIET_MS = 500;
const PROMPT_MS = 10_000;

interface Deps {
  create(folder: string): Promise<string>;
  start(session: string): Promise<boolean>;
  remove(session: string): Promise<void>;
  on(listener: (event: RuntimeEvent) => void): () => void;
}
/** A plain shell that a command can be typed into once it waits for one. */
export function createSetupShell(d: Deps) {
  const waits = new Map<string, { prompted: Promise<boolean>; stop(): void }>();

  function watch(session: string) {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let settle = (_prompted: boolean) => {};
    const prompted = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    const end = (answer: boolean) => {
      off();
      clearTimeout(quiet);
      clearTimeout(limit);
      settle(answer);
    };
    const limit = setTimeout(() => end(false), PROMPT_MS);
    const off = d.on((event) => {
      if (!('sessionId' in event) || event.sessionId !== session) return;
      if (event.type === 'exit') return end(false);
      if (event.type !== 'data' && event.type !== 'paint') return;
      clearTimeout(quiet);
      quiet = setTimeout(() => end(true), QUIET_MS);
    });
    return { prompted, stop: () => end(false) };
  }

  return {
    async open(folder: string): Promise<string> {
      const session = await d.create(folder);
      // Before it starts: a quick shell has printed its prompt by the time the start returns.
      const wait = watch(session);
      if (await d.start(session).catch(() => false)) {
        waits.set(session, wait);
        return session;
      }
      wait.stop();
      await d.remove(session);
      throw Error('The shell did not start');
    },
    prompted(session: string): Promise<boolean> {
      const wait = waits.get(session);
      waits.delete(session);
      return wait?.prompted ?? Promise.resolve(false);
    },
  };
}
