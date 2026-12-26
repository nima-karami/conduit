import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { wireName } from '@conduit/workspace/space-sync';
import type { Project } from '@conduit/workspace/types';
import type { NetworkStore } from '../shell/seams';

type State = Extract<HostToWebview, { type: 'state' }>;
type Emit = (message: HostToWebview, machine?: string | null) => void;
type Move = Extract<WebviewToHost, { type: 'session:setProject' }>;
type Refusal = Omit<Extract<HostToWebview, { type: 'session:opResult' }>, 'type' | 'requestId'>;

const NOT_DONE = 'The Cloud didn’t make this change.';
const keyOf = ({ machine, session }: Pick<SessionEntry, 'machine' | 'session'>) =>
  `${machine} ${session}`;

/**
 * A space of the Cloud is this computer's project whose `space` is its id, and otherwise a project under that id; a
 * browser has no computer, so there all are the latter. A machine's agents arrive with that machine's own project ids,
 * which mean nothing here. `host` is where Desktop's messages go on; without it there is no computer here.
 */
export function createCloudSpaces(
  network: NetworkStore,
  emit: Emit,
  listChanged: () => void,
  host?: (message: WebviewToHost) => void,
) {
  const states = new Map<string, State>();
  const read = () => (network.status() === 'signed-out' ? null : network.directory());
  let known = read();
  /** This computer's last list, which carries its projects. */
  let last: State | undefined;
  const own = () => last?.projects ?? [];
  const here = (id: string) => own().find((project) => project.id === id);
  /**
   * Made here just now, so mine, and not yet paired with their space by the engine. It pairs them by name, so until it
   * has, the Cloud's space of that name is this project and not a second one. An older project without a space may be
   * another person's, which must never be taken for mine.
   */
  const unpaired = new Set<string>();
  const spaceOf = ({ id, name, space }: Project) =>
    space ??
    (unpaired.has(id)
      ? known?.spaces.find((entry) => entry.owner === known?.me && entry.name === wireName(name))
          ?.id
      : undefined);
  const held = () =>
    new Map(
      own().flatMap((project) => {
        const space = spaceOf(project);
        return space ? [[space, project.id] as const] : [];
      }),
    );

  /** Mine, with other people in it: deleting it takes it from them too. */
  const shared = (space: string | undefined) =>
    known?.spaces.some(
      ({ id, owner, people }) =>
        id === space && owner === known?.me && people.some((person) => person !== owner),
    )
      ? { shared: true }
      : {};

  function projects(): Project[] {
    const taken = held();
    const others = (known?.spaces ?? []).filter(({ id }) => !taken.has(id) && !here(id));
    const first = own().length;
    return [
      ...own().map((project) => ({ ...project, ...shared(project.space) })),
      ...others.map(({ id, name }, i) => ({
        id,
        name,
        order: first + i,
        space: id,
        ...shared(id),
      })),
    ];
  }

  function place(state: State, machine: string): State {
    const spaces = new Map(known?.sessions.map((entry) => [keyOf(entry), entry.space]));
    const taken = held();
    return {
      ...state,
      sessions: state.sessions.map(
        (session: State['sessions'][number] & Pick<SessionView, 'waitsIn'>) => {
          // One that isn't shared yet is in its space here, though the Cloud doesn't say so.
          const space =
            spaces.get(keyOf({ machine, session: split(session.id).id })) ?? session.waitsIn?.space;
          return { ...session, projectId: space && (taken.get(space) ?? space) };
        },
      ),
    };
  }
  const placeAgain = () => {
    for (const [machine, state] of states) emit(place(state, machine), machine);
  };

  const placed = (directory: Directory | null) =>
    JSON.stringify([
      directory?.spaces.map(({ id, name, owner, people }) => [id, name, owner, people]),
      directory?.sessions.map((entry) => [keyOf(entry), entry.space]),
    ]);
  const off = network.subscribe(() => {
    const before = known;
    known = read();
    if (before === known || placed(before) === placed(known)) return;
    // Signed out, their machines are gone too; sending them again would bring them back.
    if (!known) states.clear();
    if (last) emit({ ...last, projects: projects() });
    else listChanged();
    placeAgain();
  });

  // A lost reply can leave a space on the server before the directory shows it.
  const creating = new Map<string, string>();
  async function create(name: string): Promise<string | null> {
    const own = known?.networks.find((entry) => entry.owner === known?.me);
    if (!own) return null;
    const key = JSON.stringify([own.id, name]);
    const id = creating.get(key) ?? crypto.randomUUID();
    creating.set(key, id);
    const made = await network.cloud.call('POST spaces', { body: { id, name, network: own.id } });
    if (made.ok && creating.get(key) === id) creating.delete(key);
    return made.ok ? made.value.id : null;
  }

  /** Its own machine knows the rules of a space too, so that is asked while it can be. */
  function throughMachine({ projectId, ...message }: Move): Move | null {
    const space = message.space ?? projectId;
    const machine = known?.machines.find(({ id }) => id === split(message.sessionId).machine);
    if (machine?.owner !== known?.me || !machine || !('online' in machine && machine.online))
      return null;
    return { ...message, projectId: null, ...(space ? { space } : {}) };
  }

  async function move({
    sessionId,
    projectId,
    space = projectId ?? undefined,
    confirmedGains,
  }: Move): Promise<Refusal> {
    const at = split(sessionId);
    const entry = known?.sessions.find((s) => s.machine === at.machine && s.session === at.id);
    if (!known || !entry) return { ok: false, reason: 'unknown-session' };
    const from = known.spaces.find(({ id }) => id === entry.space);
    const to = known.spaces.find(({ id }) => id === space);
    const target = to ?? from;
    if (!target || to === from) return { ok: true };
    if (to) {
      const already = new Set([known.me, from?.owner, ...(from?.people ?? []), ...confirmedGains]);
      const gains = known.people
        .filter(({ id }) => (to.owner === id || to.people.includes(id)) && !already.has(id))
        .map(({ id, name }) => ({ linkId: id, name }));
      if (gains.length > 0) return { ok: false, reason: 'needs_confirmation', gains, rules: [] };
    }
    const { machine, session } = entry;
    const moved = await network.cloud.call('PUT spaces/:id/sessions', {
      params: { id: target.id },
      // Whoever joined since then wasn't asked about, and the Cloud refuses the move.
      body: to
        ? { machine, session, in: true, people: [to.owner, ...to.people] }
        : { machine, session, in: false },
    });
    return moved.ok ? { ok: true } : { ok: false, message: NOT_DONE };
  }

  const refuse = (requestId: number) =>
    emit({ type: 'session:opResult', requestId, ok: false, message: NOT_DONE });

  const notDone = () => emit({ type: 'error', message: NOT_DONE });

  /** The Cloud is asked first, so a refused name is kept nowhere. */
  async function rename(
    message: Extract<WebviewToHost, { type: 'project:rename' }>,
    space: string,
  ): Promise<void> {
    const done = await network.cloud.call('PATCH spaces/:id', {
      params: { id: space },
      body: { name: message.name },
    });
    if (done.ok) host?.(message);
    else notDone();
  }

  /** The Cloud is asked first, so a refusal keeps the space and the project. */
  async function remove(
    message: Extract<WebviewToHost, { type: 'project:delete' }>,
    space: string,
  ): Promise<void> {
    const done = await network.cloud.call('DELETE spaces/:id', { params: { id: space } });
    if (done.ok) host?.(message);
    else refuse(message.requestId);
  }

  /** What this computer can do itself, what to ask of another, or null once answered here. */
  function beside(message: WebviewToHost): WebviewToHost | null | undefined {
    switch (message.type) {
      case 'project:create':
        return message;
      case 'project:deletePreview':
        return here(message.id) ? message : undefined;
      case 'project:rename':
      case 'project:delete': {
        const project = here(message.id);
        if (!project) return undefined;
        if (!project.space) return message;
        const owner = known?.spaces.find(({ id }) => id === project.space)?.owner;
        // Another person's isn't mine to delete; only the project here goes.
        if (message.type === 'project:delete' && owner && owner !== known?.me) return message;
        if (message.type === 'project:rename') void rename(message, project.space);
        else void remove(message, project.space);
        return null;
      }
      case 'session:setProject': {
        const { projectId } = message;
        const project = projectId === null ? undefined : here(projectId);
        const elsewhere = split(message.sessionId).machine !== null;
        if (!elsewhere) {
          const cloudOnly = !project && known?.spaces.some(({ id }) => id === projectId);
          return cloudOnly && projectId
            ? { ...message, projectId: null, space: projectId }
            : message;
        }
        if (!project) return undefined;
        if (!project.space) {
          if (message.requestId !== undefined) refuse(message.requestId);
          return null;
        }
        const moved = { ...message, projectId: project.space };
        return mine(moved);
      }
      default:
        return message;
    }
  }

  /** Of the Cloud alone: a machine is asked where it can be, else the Cloud. */
  function mine(message: WebviewToHost): WebviewToHost | null {
    const { type } = message;
    const asked = type === 'session:setProject' ? throughMachine(message) : null;
    if (asked) return asked;
    const cloud =
      type === 'project:create' ||
      type === 'project:rename' ||
      type === 'project:deletePreview' ||
      type === 'project:delete' ||
      type === 'session:setProject';
    if (!cloud) return message;
    void answer(message);
    return null;
  }

  async function answer(message: WebviewToHost): Promise<void> {
    switch (message.type) {
      case 'project:create': {
        const { requestId } = message;
        const id = await create(message.name);
        if (id !== null) emit({ type: 'project:created', requestId, id });
        else emit({ type: 'project:opResult', requestId, ok: false, reason: 'store-unavailable' });
        return;
      }
      case 'project:rename': {
        const { id, name } = message;
        const saved = await network.cloud.call('PATCH spaces/:id', {
          params: { id },
          body: { name },
        });
        if (!saved.ok) emit({ type: 'error', message: NOT_DONE });
        return;
      }
      case 'project:deletePreview':
        // Rules belong to a machine's own projects, not to a space of the Cloud.
        emit({ type: 'project:deletePreviewResult', requestId: message.requestId, rules: [] });
        return;
      case 'project:delete': {
        const gone = await network.cloud.call('DELETE spaces/:id', { params: { id: message.id } });
        const result = gone.ok ? { ok: true } : { ok: false, message: NOT_DONE };
        emit({ type: 'session:opResult', requestId: message.requestId, ...result });
        return;
      }
      case 'session:setProject': {
        const result = await move(message);
        if (message.requestId !== undefined)
          emit({ type: 'session:opResult', requestId: message.requestId, ...result });
      }
    }
  }

  return {
    projects,
    /** This computer's list, with the Cloud's other spaces after its own. */
    local(state: State): State {
      const before = JSON.stringify([...held()]);
      const old = last && new Set(own().map(({ id }) => id));
      last = state;
      for (const { id } of own()) if (old && !old.has(id)) unpaired.add(id);
      for (const id of unpaired) if (here(id)?.space || !here(id)) unpaired.delete(id);
      if (JSON.stringify([...held()]) !== before) placeAgain();
      return { ...state, projects: projects() };
    },
    /** The state of a machine's agents, each in its space of the Cloud. */
    place(state: State, machine: string): State {
      if (state.sessions.length > 0) states.set(machine, state);
      else states.delete(machine);
      return place(state, machine);
    },
    /** Returns what is left for the machines. */
    handle(message: WebviewToHost): WebviewToHost | null {
      const settled = host ? beside(message) : undefined;
      return settled === undefined ? mine(message) : settled;
    },
    close: off,
  };
}
