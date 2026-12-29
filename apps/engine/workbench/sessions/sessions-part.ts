import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { type ClientPart, parsed, typeOf } from '../part';
import type { ProjectPart } from '../project-part';
import { type Shown, shownSessions, shownState, type Viewer } from './shown-state';

const visible = z.strictObject({ type: z.literal('visible'), ids: z.array(z.string()) });

export interface SessionsDeps {
  access: Pick<AccessCheck, 'decide' | 'onChanged'> | null;
  machine(): string | null;
  sessions: { space(session: string): string | null };
  shown: { read(): Shown; onChanged(listener: () => void): () => void };
}

function viewerOf(d: SessionsDeps & { who: Principal }): Viewer | null {
  const { access, who } = d;
  const machine = d.machine();
  if (!access || !machine) return null;
  return {
    machine,
    space: d.sessions.space,
    may(action, on) {
      const answer = access.decide(who, action, on);
      return answer.ok ? answer.files : null;
    },
  };
}
/** The sessions a client on another device may see. */
export function viewsFor(d: SessionsDeps & { who: Principal }): SessionView[] {
  const viewer = viewerOf(d);
  return viewer ? shownSessions(d.shown.read(), viewer).sessions : [];
}

/** The list of sessions for a client on another device, from its first `visible` on. Desktop makes its own windows' list. */
export function createSessionsPart(
  d: SessionsDeps & {
    who: Principal;
    /** The client starts, or starts over. `seesNothing` holds from the list that was just asked for. */
    asked(seesNothing: () => boolean): void;
    project: Pick<ProjectPart, 'withRepos' | 'show' | 'onChange'>;
    /** `moves`: whether the list that waits tells of other access or other folders. */
    later(make: () => HostToWebview | null, moves: () => boolean): void;
  },
): ClientPart {
  const { access } = d;
  let asked = false;
  let waiting = false;
  let again = false;
  let last = '';
  /** They see nothing here, so they are told nothing. */
  let quiet = true;
  let hasSessions = false;
  let moved = false;
  const placesNow = () =>
    JSON.stringify(
      d.shown.read().sessions.map(({ id, home, cwd, roots }) => [id, home, cwd, roots]),
    );
  let places = placesNow();

  function list(): HostToWebview | null {
    const anyway = again;
    again = false;
    const viewer = viewerOf(d);
    if (!viewer) return null;
    const state = shownState(d.shown.read(), viewer, d.project.withRepos);
    const had = hasSessions;
    hasSessions = state.sessions.length > 0;
    // Who sees nothing here learns nothing, not even that something changed. Losing the last session they do learn.
    const isOwner =
      viewer.may('machine.settings', { kind: 'machine', id: viewer.machine }) === 'owner';
    quiet = !hasSessions && !had && !isOwner;
    if (quiet) return null;
    const text = JSON.stringify(state);
    if (!anyway && text === last) return null;
    last = text;
    return state;
  }

  /** One list waits at most, and it is made as it leaves: what it shows can be taken away while it waits. */
  function tell() {
    if (!asked || waiting) return;
    waiting = true;
    d.later(
      () => {
        waiting = false;
        moved = false;
        return list();
      },
      () => moved,
    );
  }
  function tellSessions() {
    const now = placesNow();
    moved ||= now !== places;
    places = now;
    tell();
  }
  function tellAccess() {
    moved = true;
    tell();
  }
  const stops = [
    d.shown.onChanged(tellSessions),
    d.project.onChange(tell),
    // A session that is shared or no longer shared changes this list, not the sessions.
    ...(access ? [access.onChanged(tellAccess)] : []),
  ];
  return {
    post(message) {
      if (typeOf(message) !== 'visible') return null;
      const { ids } = parsed(visible, message);
      asked = true;
      // A client that asks again has lost what it had, or waits for a session that is in the list already.
      again = true;
      tell();
      d.asked(() => quiet);
      return d.project.show(ids);
    },
    call: () => null,
    close() {
      for (const stop of stops) stop();
    },
  };
}
