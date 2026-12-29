import { useEffect, useState } from 'react';
import { log } from '../log';
import { motionAllowed, motionLevel, onMotionAllowedChange } from '../motion/allowed';
import { gpuReady } from '../motion/gpu-ready';
import { onDemand } from '../on-demand';
import './start.css';

const code = onDemand(() => import('./entrance-stage'));
const FADE_MS = 200;
/** The sessions, or the graphics card, may take longer than the app is worth keeping back. */
const WAIT_MS = 300;

const screenNow = () => document.getElementById('start');
const listeners = new Set<() => void>();
/** True while the start screen is over the app. */
export const isStarting = () => screenNow() !== null;
export function onStarted(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const failed = (what: string) => (error: unknown) =>
  log.warn('renderer', 'part of the start failed', { what, error });

/** Begins the entrance, or the fade, and sees to it that the start screen goes. Once. */
function leave(waited: Promise<void>): void {
  const startScreen = screenNow();
  if (!startScreen || startScreen.dataset.leaving !== undefined) return;
  startScreen.dataset.leaving = '';
  const end = () => {
    startScreen.dispatchEvent(new Event('end'));
    startScreen.remove();
    for (const listener of listeners) listener();
  };
  if (motionLevel() === 'off' || document.hidden) {
    end();
    return;
  }
  const fade = () => {
    startScreen.dataset.fading = '';
    setTimeout(end, FADE_MS);
  };
  const stage = code.now();
  const first = document.documentElement.dataset.start === 'first';
  if (!first || !motionAllowed() || !stage) {
    fade();
    return;
  }
  // The card first: the time can be up because of the sessions, and a card that is ready then can play.
  const inTime = Promise.race([gpuReady().then(() => true), waited.then(() => false)]);
  inTime
    .then((ready) => ready && stage.playEntrance(startScreen, end))
    .then(
      (played) => {
        if (!played) fade();
      },
      (error) => {
        failed('no entrance')(error);
        fade();
      },
    );
}

/** Takes the start screen of the page's HTML away, once the app is `ready` or has had its time. */
export function Start({ ready }: { ready: boolean }): null {
  const [late, setLate] = useState(false);
  const [waited] = useState(() => new Promise<void>((resolve) => setTimeout(resolve, WAIT_MS)));
  useEffect(() => {
    if (!isStarting()) return;
    if (document.documentElement.dataset.start === 'first') {
      code.load().catch(failed('code did not load'));
      if (motionAllowed()) void gpuReady();
    }
    const still = () => {
      if (!motionAllowed()) screenNow()?.dispatchEvent(new Event('still'));
    };
    still();
    const off = onMotionAllowedChange(still);
    let over = false;
    void waited.then(() => {
      if (!over) setLate(true);
    });
    return () => {
      over = true;
      off();
    };
  }, [waited]);
  const go = ready || late;
  useEffect(() => {
    if (go) leave(waited);
  }, [go, waited]);
  return null;
}
