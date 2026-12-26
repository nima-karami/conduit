import type { NavStop } from './navigation';
import type { PhoneSurface } from './seams';

interface Marker {
  token: string;
  position: number;
  stop: NavStop;
  account: string | null;
}

const KEY = 'conduitEditor';

const SURFACES: Record<PhoneSurface, true> = {
  agents: true,
  document: true,
  terminal: true,
  files: true,
  changes: true,
  messages: true,
};

/** The browser keeps stops across a reload into another build, which may know other surfaces. */
function readable(stop: NavStop): NavStop {
  if (!('place' in stop) || stop.place.view !== 'editor') return stop;
  const { phone } = stop.place;
  if (!phone || Object.hasOwn(SURFACES, phone)) return stop;
  return { place: { ...stop.place, phone: 'terminal' } };
}

export function connectCompactBrowserHistory(
  account: () => string | null,
  onPop: (stop?: NavStop) => void,
  back: () => void,
  forward: () => void,
) {
  let trail: Marker | undefined;
  let resumed = false;
  const marker = (): Marker | undefined => history.state?.[KEY];
  const replace = (mark: Marker) => history.replaceState({ ...history.state, [KEY]: mark }, '');

  function pop(event: PopStateEvent) {
    const landed: Marker | undefined = event.state?.[KEY];
    const owner = account();
    if (!landed || (owner !== null && landed.account !== owner)) return;
    if (landed.token !== trail?.token) {
      onPop(readable(landed.stop));
      return;
    }
    onPop();
    const delta = landed.position - trail.position;
    trail = landed;
    for (let i = 0; i < Math.abs(delta); i += 1) (delta < 0 ? back : forward)();
  }

  window.addEventListener('popstate', pop);
  return {
    record(from: NavStop, to: NavStop) {
      const owner = account();
      const prior =
        trail && trail.account === owner
          ? trail
          : { token: crypto.randomUUID(), position: 0, stop: from, account: owner };
      replace({ ...prior, stop: from });
      trail = { ...prior, position: prior.position + 1, stop: to };
      history.pushState({ ...history.state, [KEY]: trail }, '');
    },
    replace(stop: NavStop) {
      const current = marker();
      if (!current || current.account !== account()) return;
      const next = { ...current, stop };
      if (current.token === trail?.token) trail = next;
      replace(next);
    },
    resume() {
      const saved = marker();
      if (trail || resumed || !saved?.stop || saved.account !== account()) return;
      resumed = true;
      onPop(readable(saved.stop));
    },
    move(direction: -1 | 1) {
      const current = marker();
      if (!current || current.account !== account() || (direction < 0 && current.position === 0))
        return false;
      history.go(direction);
      return true;
    },
    canBack() {
      const current = marker();
      return !!current && current.account === account() && current.position > 0;
    },
    dispose() {
      window.removeEventListener('popstate', pop);
    },
  };
}
