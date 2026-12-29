export type Viewer = { person: string; device: string };
type Options = {
  owner: string;
  /** The machine's own Desktop, where this agent is on screen. */
  here?: Viewer;
  canType?: (viewer: Viewer) => boolean;
  asked: (who: Viewer, until: number) => void;
  changed: (previous: Viewer | null, next: Viewer | null) => void;
  /** This request ended. `refused` when they still wanted control. */
  over: (who: Viewer, refused: boolean) => void;
};
const REQUEST_MS = 30000;
const RECONNECT_MS = 30000;
/** Nobody at the Desktop says when they are done, so their last key has to. */
export const AT_DESK_MS = 5 * 60_000;
export function createControl(options: Options) {
  const { here } = options;
  const connected = new Set<Viewer>(here ? [here] : []);
  let idle: ReturnType<typeof setTimeout> | undefined;
  let holder: Viewer | null = null;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const requests = new Map<
    string,
    { viewer: Viewer; until: number; timer: ReturnType<typeof setTimeout> }
  >();
  const cooldowns = new Map<string, ReturnType<typeof setTimeout>>();
  function cooldown(person: string) {
    if (person === options.owner || cooldowns.has(person)) return;
    const timer = setTimeout(() => cooldowns.delete(person), REQUEST_MS);
    timer.unref();
    cooldowns.set(person, timer);
  }
  function end(person: string, refused: boolean) {
    const request = requests.get(person);
    if (!request) return;
    clearTimeout(request.timer);
    requests.delete(person);
    options.over(request.viewer, refused);
  }
  function transfer(next: Viewer | null, keepRequests = false) {
    const previous = holder;
    if (previous === next) return;
    clearTimeout(grace);
    grace = undefined;
    clearTimeout(idle);
    if (!keepRequests) for (const [person, { viewer }] of requests) end(person, viewer !== next);
    holder = next;
    if (next && next === here) atDesk(AT_DESK_MS);
    options.changed(previous, next);
  }
  function atDesk(ms: number) {
    clearTimeout(idle);
    idle = setTimeout(vacate, ms);
    idle.unref();
  }
  // Walking away is not an answer. The request still has its own deadline.
  function vacate() {
    transfer(null, true);
  }
  function eligible({ viewer, until }: { viewer: Viewer; until: number }) {
    return until > Date.now() && connected.has(viewer) && (options.canType?.(viewer) ?? true);
  }
  function owns(viewer: Viewer) {
    return viewer === holder && connected.has(viewer);
  }
  function ask(viewer: Viewer) {
    if (!connected.has(viewer) || owns(viewer) || requests.has(viewer.person)) return false;
    if (!holder || viewer.person === options.owner || holder.person === viewer.person) {
      transfer(viewer);
      return true;
    }
    if (cooldowns.has(viewer.person)) return false;
    const until = Date.now() + REQUEST_MS;
    const timer = setTimeout(() => end(viewer.person, true), REQUEST_MS);
    timer.unref();
    requests.set(viewer.person, { viewer, until, timer });
    options.asked(viewer, until);
    return true;
  }
  function release(viewer: Viewer, explicit = true) {
    if (requests.get(viewer.person)?.viewer === viewer) {
      end(viewer.person, false);
      cooldown(viewer.person);
    }
    if (holder === viewer) {
      cooldown(viewer.person);
      if (explicit) transfer([...requests.values()].find(eligible)?.viewer ?? null);
      else vacate();
    }
  }
  /** Whether a viewer that attaches now gets control without asking. */
  function given(viewer: Viewer, canType: boolean) {
    if (!canType) return false;
    if (!holder) return viewer.person === options.owner;
    return !!grace && holder.device === viewer.device && holder.person === viewer.person;
  }
  return {
    given,
    pending(viewer: Viewer) {
      if (!owns(viewer) && viewer.person !== options.owner) return [];
      return [...requests.values()]
        .filter((r) => r.until > Date.now())
        .map((r) => ({ person: r.viewer.person, until: r.until }));
    },
    owns,
    ask,
    release,
    current: () => holder?.person ?? null,
    /** Who has Control and on which device; `current` says only who. */
    holder: (): Viewer | null => holder && { person: holder.person, device: holder.device },
    attach(viewer: Viewer, canType = true) {
      connected.add(viewer);
      if (!canType) {
        if (grace && holder?.device === viewer.device && holder.person === viewer.person) vacate();
        return;
      }
      if (given(viewer, canType)) transfer(viewer);
    },
    take: ask,
    /** A key pressed at the machine itself, `ago` milliseconds back. False when somebody else has control. */
    typedHere(ago = 0) {
      if (!here || (holder && holder !== here)) return false;
      transfer(here);
      atDesk(AT_DESK_MS - ago);
      return true;
    },
    leaveHere() {
      if (here && holder === here) vacate();
    },
    answer(viewer: Viewer, person: string, allow: boolean) {
      if (!connected.has(viewer) || (!owns(viewer) && viewer.person !== options.owner))
        return false;
      const request = requests.get(person);
      if (!request) return false;
      const waiting = eligible(request);
      if (waiting && allow) {
        transfer(request.viewer);
        return true;
      }
      end(person, true);
      if (waiting) cooldown(person);
      return waiting;
    },
    disconnect(viewer: Viewer) {
      if (!connected.delete(viewer)) return;
      if (requests.get(viewer.person)?.viewer === viewer) {
        end(viewer.person, false);
        cooldown(viewer.person);
      }
      if (holder !== viewer) return;
      grace = setTimeout(vacate, RECONNECT_MS);
      grace.unref();
    },
    recheckDisconnected(canType: (viewer: Viewer) => boolean) {
      if (holder && !connected.has(holder) && !canType(holder)) release(holder, false);
    },
    close() {
      connected.clear();
      clearTimeout(idle);
      for (const timer of cooldowns.values()) clearTimeout(timer);
      cooldowns.clear();
      for (const person of requests.keys()) end(person, true);
      transfer(null);
    },
  };
}
