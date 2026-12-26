import { TERMINAL_TABID } from '../editor/tab-overflow';
import { motionAllowed } from '../motion/allowed';
import { inSteps, play } from '../motion/frames';
import { Spring } from '../motion/piece';

const FLIGHT_S = 0.85;
const SWOLLEN = 0.25;

/** The opened agent's icon goes from its row to the agent's tab, which shows it from then on. */
export function flyToTab(mark: HTMLElement): void {
  if (typeof matchMedia !== 'function' || !motionAllowed()) return;
  const from = mark.getBoundingClientRect();
  if (from.width === 0) return;
  const copy = mark.cloneNode(true) as HTMLElement;
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: '0',
    zIndex: 'var(--layer-popover)',
    pointerEvents: 'none',
  });
  const x = new Spring(0, 95, 17);
  const y = new Spring(0, 150, 22);
  const size = new Spring(1 + SWOLLEN, 150, 22);
  let age = 0;
  let aimed = false;
  play(
    (seconds) => {
      // The tab is asked for only now: it is drawn by the render the click starts.
      if (!aimed) {
        aimed = true;
        const tab = document.querySelector(`[data-tabid="${TERMINAL_TABID}"] .tab__spark`);
        const to = tab?.getBoundingClientRect();
        if (!to || to.width === 0) return false;
        x.target = to.left + to.width / 2 - (from.left + from.width / 2);
        y.target = to.top + to.height / 2 - (from.top + from.height / 2);
        size.target = to.width / from.width;
        document.body.append(copy);
      }
      age += seconds;
      inSteps(seconds, (part) => {
        for (const spring of [x, y, size]) spring.step(part);
      });
      copy.style.transform = `translate(${x.value.toFixed(1)}px,${y.value.toFixed(1)}px) scale(${size.value.toFixed(3)})`;
      return age < FLIGHT_S;
    },
    () => copy.remove(),
  );
}
