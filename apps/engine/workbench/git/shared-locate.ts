import type { HostToWebview } from '@conduit/workspace/protocol';
import { repository } from './repository';
import type { WindowScope } from './scope';

type Found = Awaited<ReturnType<typeof repository>>;
interface Look {
  running: Promise<unknown>;
  next?: Promise<{ found: Found; said: HostToWebview[] }>;
}

/**
 * Where a folder's repository is, looked up once for all with the same folders. After a change every client asks at
 * nearly the same time. One that is already under way began before the question, so those who ask then share the next.
 * What someone may do is theirs alone: each asker checks that before and after.
 */
export function createSharedLocate() {
  const looks = new Map<string, Look>();

  async function look(dir: string, roots: readonly string[], all: readonly string[]) {
    const said: HostToWebview[] = [];
    const scope: WindowScope = {
      owner: false,
      roots: (id) => (id === undefined ? all : roots),
      allow: () => true,
      emit: (message) => said.push(message),
    };
    // The shared Changes read checks Git dirs against all folders the viewer may read.
    return { found: await repository(scope, dir, 'asked', 'files.read', all), said };
  }

  return async function locate(d: WindowScope, dir: string, id?: string): Promise<Found> {
    if (d.owner) return repository(d, dir, id);
    const [roots, all] = [d.roots(id), d.roots()];
    const key = JSON.stringify([dir, roots, all]);
    const start = () => look(dir, roots, all);
    let mine: NonNullable<Look['next']>;
    const current = looks.get(key);
    if (current) {
      current.next ??= current.running.then(() => {
        const running = start();
        track(running);
        return running;
      });
      mine = current.next;
    } else {
      mine = start();
      track(mine);
    }
    const { found, said } = await mine;
    for (const message of said) d.emit(message);
    return found;

    function track(running: Promise<unknown>) {
      const entry: Look = { running };
      looks.set(key, entry);
      const done = () => {
        if (looks.get(key) === entry && !entry.next) looks.delete(key);
      };
      running.then(done, done);
    }
  };
}
