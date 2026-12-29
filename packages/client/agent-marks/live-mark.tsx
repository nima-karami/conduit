import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import { useLayoutEffect, useRef, useState } from 'react';
import { SessionGlyph } from '../icons';
import { type Film, startFilm } from './film';
import { joinLoop, motionReduced } from './frame-loop';
import {
  easePose,
  holds,
  type MarkFigure,
  type MarkState,
  mix,
  moves,
  type Pose,
  pose,
  SETTLE_S,
  samePose,
  stillPose,
} from './pose';
import './live-mark.css';

export type { MarkState } from './pose';

export const MARK_WORDS: Record<MarkState, string> = {
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  done: 'Done',
  offline: 'Offline',
  ended: 'Ended',
};

/** Keeps neighbours from hopping in step. */
let born = 0;

const f = (n: number) => n.toFixed(2);

const figureOf = (icon: ResolvedSessionIcon): MarkFigure =>
  icon.type !== 'lucide' && (icon.kind === 'claude' || icon.kind === 'codex') ? icon.kind : 'plain';

const written = new WeakMap<Element, Map<string, string>>();

/** Writes only what differs from what is there, so a held pose touches nothing. */
function changed(element: Element, name: string, value: string): boolean {
  let held = written.get(element);
  if (!held) {
    held = new Map();
    written.set(element, held);
  }
  if (held.get(name) === value) return false;
  held.set(name, value);
  return true;
}
function attr(element: Element | undefined, name: string, value: string): void {
  if (element && changed(element, name, value)) element.setAttribute(name, value);
}
function css(element: HTMLElement | SVGElement, name: string, value: string): void {
  if (changed(element, name, value)) element.style.setProperty(name, value);
}

const parts = new WeakMap<Element, Map<string, Element[]>>();

function partsOf(body: Element, part: string): Element[] {
  let held = parts.get(body);
  if (!held) {
    held = new Map();
    parts.set(body, held);
  }
  let found = held.get(part);
  if (!found) {
    found = [...body.querySelectorAll(`[data-part="${part}"]`)];
    held.set(part, found);
  }
  return found;
}

/** Moves the drawn figure to a pose by transforms alone: its shapes keep their geometry. */
function draw(host: Element, figure: MarkFigure, size: number, o: Pose): void {
  const body = host.querySelector<HTMLElement | SVGElement>('[data-part="body"]');
  if (!body) return;
  css(body, 'opacity', f(o.op));
  css(body, 'filter', o.grey > 0.01 ? `grayscale(${f(o.grey)})` : '');
  if (figure === 'plain') {
    css(
      body,
      'transform',
      `translateY(${f((o.y * size) / 24)}px) rotate(${f(o.r)}deg) scale(${f(o.sx)}, ${f(o.sy)})`,
    );
    return;
  }
  const feet = 19 + o.y + (figure === 'claude' ? o.sit * 2.6 : 0);
  attr(
    body,
    'transform',
    `translate(12 ${f(feet)}) rotate(${f(o.r)}) scale(${f(o.sx)} ${f(o.sy)}) translate(-12 -19)`,
  );
  if (figure === 'claude') {
    partsOf(body, 'leg').forEach((leg, i) => {
      // Hangs from the body's foot, at 16.
      const k = Math.max(0.01, (3 + o.legs[i]) * (1 - o.sit * 0.98)) / 3;
      attr(leg, 'transform', `matrix(1 0 0 ${f(k)} 0 ${f(16 * (1 - k))})`);
    });
    partsOf(body, 'arm').forEach((arm, i) => {
      attr(arm, 'transform', `translate(0 ${f(i ? o.armR : o.armL)})`);
    });
    const k = o.open / 3;
    const middle = 10.5 + (o.open < 1 ? 1 : 0);
    for (const eye of partsOf(body, 'eye')) {
      attr(eye, 'transform', `matrix(1 0 0 ${f(k)} ${f(o.eye)} ${f(middle - 10.5 * k)})`);
    }
    return;
  }
  const g = (a: number, b: number) => f(mix(a, b, o.tick));
  const prompt = partsOf(body, 'prompt')[0];
  attr(
    prompt,
    'd',
    `M${g(7.5, 7)} ${g(8.5, 12.4)}L${g(11, 10.6)} ${g(12, 15.8)}L${g(7.5, 17.2)} ${g(15.5, 8.8)}`,
  );
  attr(prompt, 'transform', `translate(${f(o.cx * (1 - o.tick))} 0)`);
  const cursor = partsOf(body, 'cursor')[0] as SVGElement | undefined;
  if (!cursor) return;
  const k = Math.max(0.01, o.ln * (1 - o.tick)) / 4;
  attr(cursor, 'transform', `matrix(${f(k)} 0 0 1 ${f(12.5 * (1 - k))} 0)`);
  css(cursor, 'opacity', f((1 - o.tick) * (o.ln > 0.05 ? 1 : 0)));
}

function Figure({ icon, size }: { icon: ResolvedSessionIcon; size: number }) {
  const figure = figureOf(icon);
  if (figure === 'plain') {
    return (
      <span className="live-mark__body" data-part="body">
        <SessionGlyph icon={icon} size={size} />
      </span>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {figure === 'claude' ? <Claude /> : <Codex />}
    </svg>
  );
}

/** The same figure standing still, for a program that is named rather than running. */
export function ProgramMark({ icon, size = 24 }: { icon: ResolvedSessionIcon; size?: number }) {
  return (
    <span
      className="live-mark"
      data-figure={figureOf(icon)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Figure icon={icon} size={size} />
    </span>
  );
}

const Claude = () => (
  <g data-part="body" fill="var(--mark-claude)">
    <rect x="4" y="6" width="16" height="10" />
    <rect data-part="arm" x="1" y="9" width="3" height="3" />
    <rect data-part="arm" x="20" y="9" width="3" height="3" />
    {[5, 9, 13, 17].map((x) => (
      <rect key={x} data-part="leg" x={x} y="16" width="2" height="3" />
    ))}
    <rect data-part="eye" x="8" y="9" width="2" height="3" fill="var(--mark-panel)" />
    <rect data-part="eye" x="14" y="9" width="2" height="3" fill="var(--mark-panel)" />
  </g>
);

const Codex = () => (
  <g data-part="body">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="var(--mark-ink)" />
    <path
      data-part="prompt"
      d="M7.5 8.5L11 12L7.5 15.5"
      fill="none"
      stroke="var(--mark-panel)"
      strokeWidth="2"
    />
    <line
      data-part="cursor"
      x1="12.5"
      y1="15.5"
      x2="16.5"
      y2="15.5"
      stroke="var(--mark-panel)"
      strokeWidth="2"
    />
  </g>
);

/**
 * An agent's program icon, alive: it shows the agent's state by how it moves, and by a held pose
 * where motion is off. `label` is the accessible name; pass "" where the row already says the state.
 */
export function LiveMark({
  icon,
  state,
  size = 24,
  label = MARK_WORDS[state],
  className,
}: {
  icon: ResolvedSessionIcon;
  state: MarkState;
  size?: number;
  label?: string;
  className?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const [phase] = useState(() => (born++ % 8) * 1.37);
  const figure = figureOf(icon);
  const target = useRef({ state, size, since: Infinity, changed: false });
  const shown = useRef<Pose | null>(null);
  const loop = useRef<ReturnType<typeof joinLoop> | null>(null);
  const film = useRef<Film | null>(null);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    shown.current = null;
    const endFilm = () => {
      film.current?.end();
      film.current = null;
    };
    loop.current = joinLoop({
      element,
      frame(seconds, dt) {
        const now = target.current;
        if (film.current) {
          if (!now.changed) return Number.POSITIVE_INFINITY;
          shown.current = pose(figure, film.current.state, seconds + phase);
          endFilm();
        }
        if (now.changed) {
          now.since = seconds;
          now.changed = false;
        }
        const since = seconds - now.since;
        const to = pose(figure, now.state, seconds + phase, since < 0 ? Infinity : since);
        // A blink snaps: easing into and out of it would cost a run of frames for nothing.
        const blink = now.state === 'idle' && since > SETTLE_S;
        const next =
          shown.current && !blink ? easePose(shown.current, to, 1 - Math.exp(-dt * 14)) : to;
        const settling = figure === 'plain' && now.state === 'done' && since < SETTLE_S;
        const arrived = samePose(next, to);
        shown.current = arrived ? to : next;
        draw(element, figure, now.size, shown.current);
        if (since > SETTLE_S) {
          film.current = startFilm(element, figure, now.state, now.size, seconds + phase, (on, o) =>
            draw(on, figure, now.size, o),
          );
          if (film.current) return Number.POSITIVE_INFINITY;
        }
        return arrived && !settling ? holds(figure, now.state, seconds + phase) : 0;
      },
      seen: (inView) => film.current?.seen(inView),
      still() {
        endFilm();
        shown.current = stillPose(figure, target.current.state);
        draw(element, figure, target.current.size, shown.current);
      },
    });
    return () => {
      endFilm();
      loop.current?.leave();
    };
  }, [figure, phase]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const was = target.current;
    if (was.state !== state) {
      was.state = state;
      was.changed = true;
    }
    if (was.size !== size) {
      was.size = size;
      film.current?.end();
      film.current = null;
    }
    // A mark that is new, or has motion off, is drawn where it belongs without travelling there.
    if (!shown.current || motionReduced()) {
      was.changed = false;
      was.since = -Infinity;
      shown.current = motionReduced()
        ? stillPose(figure, state)
        : pose(figure, state, performance.now() / 1000 + phase);
      draw(element, figure, size, shown.current);
    }
    // A mark at rest that has nowhere new to go asks for no frame at all.
    if (moves(state) || was.changed) loop.current?.wake();
  }, [state, size, figure, phase]);

  return (
    <span
      ref={host}
      className={className ? `live-mark ${className}` : 'live-mark'}
      data-state={state}
      data-figure={figure}
      style={{ width: size, height: size }}
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
    >
      <Figure icon={icon} size={size} />
    </span>
  );
}
