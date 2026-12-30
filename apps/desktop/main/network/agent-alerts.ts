import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import type { QuietState, RemoteAsk } from '@conduit/workspace/conduit-mcp/ui-types';
import {
  agentAlertText,
  createAgentAlerts,
  myAgents,
  type RemoteAgent,
  waitingMachines,
  wakeIn,
} from '@conduit/workspace/network/agent-alerts';

type Peer = Pick<NetworkPeer, 'state' | 'onState' | 'onEvent'>;
const RETRY_MS = 5000;

/** The directory as it is now, or null while it can't be read. */
export function watchDirectory(
  peer: Peer,
  cloud: CloudCaller,
  publish: (directory: Directory | null) => void,
) {
  let reading: AbortController | undefined;
  let again = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function drop() {
    clearTimeout(retry);
    reading?.abort();
    reading = undefined;
    again = false;
  }
  async function read() {
    clearTimeout(retry);
    if (peer.state() !== 'online') return;
    if (reading) {
      again = true;
      return;
    }
    const request = new AbortController();
    reading = request;
    const answer = await cloud
      .call('GET directory', { signal: request.signal })
      // The Cloud caller records it, and this reads again below.
      .catch(() => undefined);
    if (request.signal.aborted) return;
    reading = undefined;
    if (answer?.ok) publish(answer.value);
    else retry = setTimeout(() => void read(), RETRY_MS);
    if (again) {
      again = false;
      void read();
    }
  }
  const offState = peer.onState(() => {
    if (peer.state() === 'online') void read();
    else {
      drop();
      publish(null);
    }
  });
  const offEvent = peer.onEvent(({ t }) => {
    if (t === 'directory' || t === 'access' || t === 'presence') void read();
  });
  void read();
  return () => {
    offState();
    offEvent();
    drop();
  };
}

type Deps = {
  enabled(): boolean;
  focused(): boolean;
  show(body: string, onClick: () => void): () => void;
  alert(): void;
  open(sessionId: string, showQuestion: boolean): void;
  /** Opens the bell, on the row of a question that has no agent to open here. */
  openAsk(requestId?: string): void;
  counts(needing: RemoteAgent[], machineQuestions: number): void;
};

/** Main decides, once for the device however many windows there are. */
export function createDesktopAgentAlerts(deps: Deps) {
  let tracker = createAgentAlerts();
  let mine = new Set<string>();
  let machines = new Set<string>();
  const shown = new Map<string, () => void>();
  let waiting: Set<string> | null = null;
  let last: Directory | null = null;
  function close(key: string) {
    shown.get(key)?.();
    shown.delete(key);
  }
  function raise(key: string, body: string, onClick: () => void) {
    if (!deps.enabled() || deps.focused()) return;
    close(key);
    shown.set(key, deps.show(body, onClick));
    deps.alert();
  }
  function askText({ handle, machineId }: RemoteAsk) {
    const agent = last?.sessions.find((s) => s.machine === machineId && s.session === handle);
    const machine = last?.machines.find(({ id }) => id === machineId)?.name;
    // The request's own words come from the agent, and those never reach a system notice.
    return `${agent?.title ?? 'An agent'} on ${machine ?? 'another machine'} needs your approval`;
  }
  let quiet: QuietState | undefined;
  let here: string | null = null;
  let wake: ReturnType<typeof setTimeout> | undefined;
  function read(directory: Directory | null) {
    const { alerts, ended, wakeAt } = tracker.next(directory, here, quiet);
    clearTimeout(wake);
    if (wakeAt !== undefined) wake = setTimeout(() => read(last), wakeIn(wakeAt, Date.now()));
    for (const key of ended) close(key);
    for (const alert of alerts)
      raise(alert.key, agentAlertText(alert), () => {
        if (alert.session === null) {
          if (machines.has(alert.machine)) deps.openAsk();
        } else if (mine.has(alert.key)) deps.open(alert.key, !alert.finished);
      });
  }
  return {
    /** As the window heard it from the agents' machines. */
    quietThere(sessions: QuietState['sessions']) {
      quiet = { sessions, threads: {} };
    },
    /** This computer's engine; null while it can't be heard, so what waits next was already there. */
    asks(list: readonly RemoteAsk[] | null) {
      if (!list) {
        waiting = null;
        return;
      }
      const before = waiting;
      const now = new Set(list.map(({ id }) => id));
      waiting = now;
      for (const id of before ?? []) if (!now.has(id)) close(`ask:${id}`);
      if (!before) return;
      for (const ask of list)
        if (!before.has(ask.id))
          raise(`ask:${ask.id}`, askText(ask), () => {
            if (waiting?.has(ask.id)) deps.openAsk(ask.id);
          });
    },
    directory(directory: Directory | null, thisMachine: string | null) {
      here = thisMachine;
      last = directory ?? last;
      const agents = myAgents(directory, thisMachine);
      const waitingThere = waitingMachines(directory, thisMachine);
      deps.counts(
        agents.filter(({ needsYou }) => needsYou),
        waitingThere.reduce((sum, { questions }) => sum + questions, 0),
      );
      machines = new Set(waitingThere.map(({ machine }) => machine));
      if (directory) mine = new Set(agents.map(({ key }) => key));
      read(directory);
    },
    /** Signed out, or this computer lost its access. */
    closed() {
      clearTimeout(wake);
      tracker = createAgentAlerts();
      mine = new Set();
      machines = new Set();
      last = null;
      for (const key of [...shown.keys()]) if (!key.startsWith('ask:')) close(key);
      deps.counts([], 0);
    },
  };
}
