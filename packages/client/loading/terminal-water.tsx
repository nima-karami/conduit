import type { Terminal } from '@xterm/xterm';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { motionLevel, onMotionLevelChange } from '../motion/allowed';
import { Waiting } from './loading';
import './terminal-water.css';

// No 'scroll': the terminal scrolls by itself when its kept text comes back.
const WANTS = ['keydown', 'pointerdown', 'click', 'wheel', 'touchstart'] as const;
const PASSIVE_CAPTURE = { passive: true, capture: true } as const;

export function TerminalWater({
  phase,
  terminal,
}: {
  phase: 'waiting' | 'output' | 'off';
  terminal: RefObject<Pick<Terminal, 'onSelectionChange' | 'hasSelection'> | null>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(false);
  if (phase === 'waiting' && settled) setSettled(false);
  useLayoutEffect(() => {
    const layer = host.current;
    const pane = layer?.parentElement;
    if (phase !== 'output' || settled || !layer || !pane) return;
    const end = () => {
      layer.style.visibility = 'hidden';
      setSettled(true);
    };
    const canvas = layer.querySelector('canvas');
    if (
      !canvas ||
      Number(canvas.style.opacity) < 0.1 ||
      motionLevel() !== 'full' ||
      document.hidden
    ) {
      end();
      return;
    }
    // xterm paints independently, so only the waiting surface recedes.
    const reveal = layer.animate([{ clipPath: 'inset(0% 0 0)' }, { clipPath: 'inset(100% 0 0)' }], {
      duration: 180,
      easing: 'ease-out',
      fill: 'both',
    });
    reveal.onfinish = end;
    for (const type of WANTS) pane.addEventListener(type, end, PASSIVE_CAPTURE);
    const term = terminal.current;
    // xterm also says so when it resizes, with nothing selected.
    const selection = term?.onSelectionChange(() => {
      if (term.hasSelection()) end();
    });
    const unwatchMotion = onMotionLevelChange(() => {
      if (motionLevel() !== 'full') end();
    });
    const visibility = () => {
      if (document.hidden) end();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      reveal.cancel();
      for (const type of WANTS) pane.removeEventListener(type, end, PASSIVE_CAPTURE);
      selection?.dispose();
      unwatchMotion();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [phase, settled, terminal]);

  if (phase === 'off' || settled) return null;
  return (
    <div className="terminal-water" data-phase={phase} ref={host}>
      <Waiting kind="terminal" label={phase === 'waiting' ? 'Connecting…' : undefined} />
    </div>
  );
}
