import type { AppSettings } from '@conduit/workspace/settings';
import { themeById, themeOptionValues, themePicks } from '@conduit/workspace/themes';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { LIGHT_RGB } from '../loading/water';
import { motionLevel, onMotionLevelChange } from '../motion/allowed';
import { play } from '../motion/frames';
import { stillName } from '../themes/scene';
import './background-view.css';

export function BackgroundView({
  settings,
  update,
  frame,
  trigger,
  returning,
  phone,
  onClose,
  onReturned,
}: {
  settings: AppSettings;
  update(patch: Partial<AppSettings>): void;
  frame: RefObject<HTMLDivElement | null>;
  trigger: HTMLButtonElement;
  returning: boolean;
  phone: boolean;
  onClose(): void;
  onReturned(): void;
}) {
  const moving = useSyncExternalStore(onMotionLevelChange, motionLevel) === 'full';
  const [resting, setResting] = useState(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const view = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const touch = useRef<{ id: number; x: number; y: number } | null>(null);
  const wave = useRef<SVGSVGElement>(null);
  const progress = useRef(0);
  const theme = themeById(settings.theme);
  const picks = themePicks(theme, settings.themeOptions);
  const background = picks.find((pick) => pick.option.choices.some((choice) => choice.options));
  const color = picks.find((pick) => pick.option.choices.some((choice) => choice.swatch));
  const pick = (key: string, value: string) => ({
    ...settings.themeOptions,
    [theme.family]: { ...settings.themeOptions[theme.family], [key]: value },
  });
  const step = (by: number) => {
    if (!background) return;
    const choices = background.option.choices;
    const current = choices.findIndex(({ id }) => id === background.value);
    const next = choices[(current + by + choices.length) % choices.length];
    const focusedTile = bar.current
      ?.querySelector('.settings-background-tiles')
      ?.contains(document.activeElement);
    update({ themeOptions: pick(background.key, next.id) });
    if (focusedTile)
      bar.current
        ?.querySelectorAll<HTMLButtonElement>('.settings-background-tiles button')
        [(current + by + choices.length) % choices.length]?.focus();
  };

  const restAfterActivity = useCallback(() => {
    clearTimeout(timeout.current);
    if (!moving) return;
    timeout.current = setTimeout(() => {
      if (!bar.current?.matches(':hover') && !bar.current?.querySelector(':focus'))
        setResting(true);
    }, 2600);
  }, [moving]);

  function wake() {
    setResting(false);
    restAfterActivity();
  }

  useEffect(() => {
    restAfterActivity();
    return () => clearTimeout(timeout.current);
  }, [restAfterActivity]);

  useLayoutEffect(() => {
    view.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const page = frame.current;
    const surface = wave.current;
    if (!page || !surface) return;
    const [water, rim, lip, drops] = surface.querySelectorAll('path');
    const dialog = view.current;
    if (!water || !rim || !lip || !drops || !dialog) return;
    const box = page.getBoundingClientRect();
    const origin = trigger.getBoundingClientRect();
    const plug = origin.left + origin.width / 2;
    const direction = returning ? -1 : 1;
    const end = returning ? 0 : 1;
    let elapsed = 0;
    let cancelled = false;

    function settle() {
      if (cancelled || !page || !water || !lip || !drops || !dialog) return;
      progress.current = end;
      page.style.clipPath = '';
      page.style.visibility = returning ? '' : 'hidden';
      water.removeAttribute('d');
      rim.removeAttribute('d');
      lip.removeAttribute('d');
      drops.removeAttribute('d');
      delete dialog.dataset.flowProgress;
      delete dialog.dataset.draining;
      if (returning) onReturned();
    }

    if (!moving || document.hidden) {
      settle();
      return;
    }

    page.style.visibility = '';
    function draw() {
      if (!page || !water || !lip || !drops || !dialog) return;
      const amount = progress.current;
      const eased = amount * amount * (1.7 - 0.7 * amount);
      const swell = Math.sin(Math.PI * amount);
      const small = box.width < 600;
      dialog.dataset.flowProgress = String(returning ? 1 - amount : amount);
      dialog.toggleAttribute('data-draining', !returning && amount < 0.74);
      const edgeAt = (x: number) => {
        const distance = box.left + x - plug;
        const spread = small ? 90 : 210;
        const dip =
          direction *
          swell *
          (small ? 90 : 190) *
          Math.exp(-(distance * distance) / (2 * spread * spread));
        const phase = (x / box.width) * (small ? 5 : 14);
        return (
          -40 -
          150 * swell +
          (box.height + 80 + 150 * swell) * eased +
          dip +
          Math.sin(phase * 0.65 + elapsed * 7) * 13 +
          Math.sin(phase * 1.5 - elapsed * 10) * 6 +
          swell *
            12 *
            Math.sin(Math.abs(distance) / 38 - elapsed * 13) *
            Math.exp(-Math.abs(distance) / 240)
        );
      };
      const points = Array.from({ length: 53 }, (_, index) => {
        const x = (index * box.width) / 52;
        return [x, edgeAt(x)] as const;
      });
      page.style.clipPath = `polygon(${points.map(([x, y]) => `${x}px ${y}px`).join(',')}, 100% 100%, 0 100%)`;
      const path = points.map(([x, y]) => `${x + box.left},${y + box.top}`);
      lip.setAttribute('d', `M${path.join('L')}`);
      const band = (height: number, phase: number) => {
        const trailing = points
          .map(([x, y], index) => {
            const depth =
              height *
              (0.25 + 0.75 * swell) *
              (1 + 0.45 * Math.sin(index * 0.7 + phase + elapsed * 3));
            return `${x + box.left},${y + box.top + depth}`;
          })
          .reverse();
        return `M${path.join('L')}L${trailing.join('L')}Z`;
      };
      water.setAttribute('d', band(50, 1));
      rim.setAttribute('d', band(8, 3));
      // Each drop follows the moving waterline so it lands back on the surface.
      const spray = Array.from({ length: 11 }, (_, index) => {
        const phase = (amount - (0.1 + index * 0.066)) / 0.26;
        if (phase <= 0 || phase >= 1) return '';
        const x =
          box.width * ((index * 0.382 + 0.13) % 1) +
          ((index % 2 ? 1 : -1) * 26 * phase * box.width) / 1440;
        const lift = (46 + ((index * 37) % 58)) * 4 * phase * (1 - phase);
        const radius = (3 + ((index * 5) % 4)) * Math.sqrt(Math.sin(Math.PI * phase));
        const height = radius * (1 + 0.5 * Math.abs(1 - 2 * phase));
        const y = box.top + edgeAt(x) - lift;
        return `M${box.left + x - radius},${y}a${radius},${height} 0 1 0 ${2 * radius},0a${radius},${height} 0 1 0 ${-2 * radius},0Z`;
      });
      drops.setAttribute('d', spray.join(''));
    }
    draw();
    const stop = play((seconds) => {
      elapsed += seconds;
      progress.current = Math.max(
        0,
        Math.min(1, progress.current + (direction * seconds) / (returning ? 0.8 : 0.95)),
      );
      draw();
      return progress.current !== end;
    }, settle);
    return () => {
      cancelled = true;
      stop();
      page.style.clipPath = '';
    };
  }, [frame, moving, onReturned, returning, trigger]);

  return (
    <div
      ref={view}
      className="settings-background-view"
      role="dialog"
      aria-modal="true"
      aria-label="Background"
      tabIndex={-1}
      onPointerMove={(event) => {
        if (!phone && event.pointerType === 'mouse') wake();
      }}
      onKeyDown={(event) => {
        wake();
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          step(event.key === 'ArrowLeft' ? -1 : 1);
        }
        if (event.key === 'Tab') {
          const buttons = bar.current?.querySelectorAll('button');
          if (!buttons?.length) return;
          const edge = event.shiftKey ? buttons[0] : buttons[buttons.length - 1];
          if (document.activeElement === edge || !bar.current?.contains(document.activeElement)) {
            event.preventDefault();
            (event.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus();
          }
        }
      }}
    >
      <button
        className="settings-background-dismiss"
        type="button"
        tabIndex={-1}
        aria-label={phone ? 'Show background controls' : 'Return to Appearance'}
        onPointerDown={(event) => {
          if (!phone || !event.isPrimary) return;
          touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }}
        onPointerUp={(event) => {
          const start = touch.current;
          touch.current = null;
          if (!phone || start?.id !== event.pointerId) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
          wake();
        }}
        onPointerCancel={() => {
          touch.current = null;
        }}
        onClick={phone ? wake : onClose}
      />
      <svg
        ref={wave}
        className="settings-background-wave"
        aria-hidden="true"
        style={{ '--settings-wave-light': `rgb(${LIGHT_RGB.join(' ')})` } as React.CSSProperties}
      >
        <path className="settings-background-wave__water" />
        <path className="settings-background-wave__rim" />
        <path className="settings-background-wave__lip" />
        <path className="settings-background-wave__drops" />
      </svg>
      <div
        ref={bar}
        className="settings-background-bar"
        data-resting={(moving && resting) || undefined}
        data-returning={returning || undefined}
        onFocus={wake}
        onBlur={wake}
      >
        <button
          className="iconbtn"
          aria-label="Previous background"
          type="button"
          onClick={() => step(-1)}
        >
          <ChevronLeft size={16} />
        </button>
        <div className="settings-background-tiles" role="group" aria-label="Backgrounds">
          {background?.option.choices.map((choice) => (
            <button
              type="button"
              key={choice.id}
              aria-label={choice.label}
              title={choice.label}
              aria-pressed={choice.id === background.value}
              onClick={() => update({ themeOptions: pick(background.key, choice.id) })}
            >
              <span
                className="themepic"
                data-still={stillName(themeOptionValues(theme, pick(background.key, choice.id)))}
              />
            </button>
          ))}
        </div>
        <button
          className="iconbtn"
          aria-label="Next background"
          type="button"
          onClick={() => step(1)}
        >
          <ChevronRight size={16} />
        </button>
        <div className="settings-background-colors" role="group" aria-label="Colors">
          {color?.option.choices.map((choice) => (
            <button
              type="button"
              key={choice.id}
              aria-label={choice.label}
              title={choice.label}
              aria-pressed={choice.id === color.value}
              onClick={() => update({ themeOptions: pick(color.key, choice.id) })}
            >
              <span style={{ background: choice.swatch }} />
            </button>
          ))}
        </div>
        <button className="iconbtn" aria-label="Close background" type="button" onClick={onClose}>
          <X size={16} />
        </button>
        <span className="sr-only" role="status">
          {background?.option.choices.find(({ id }) => id === background.value)?.label}
        </span>
      </div>
    </div>
  );
}
