import type { FromScene, Scene, SceneFactory, SceneState, SceneThemeId, ToScene } from './scene';
import { openContext } from './scene-context';

const FRAME_MS = 1000 / 30;
/** A stalled timer (a sleeping machine) must not show up as a jump in the picture. */
const MAX_STEP_S = 0.1;

export interface ScenePort {
  post(message: FromScene): void;
  close(): void;
}

/** The worker's side of a scene: when to draw, and when to give up. */
export function createSceneRunner(
  scenes: Record<SceneThemeId, SceneFactory>,
  port: ScenePort,
): (message: ToScene) => void {
  let canvas: OffscreenCanvas | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let scene: Scene | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let size = { width: 1, height: 1 };
  let resized = true;
  let changed = true;
  let running = false;
  let snap = false;
  let visible = false;
  let state: SceneState = { options: {}, still: false };
  let over = false;
  let announced = false;
  let seconds = 0;
  let drawnAt: number | null = null;
  let movedAt: number | null = null;

  function halt() {
    clearTimeout(timer);
    timer = undefined;
  }

  function stop() {
    over = true;
    halt();
    try {
      scene?.dispose();
    } catch {
      // A lost context can refuse even this; the worker's end frees everything anyway.
    }
    scene = null;
  }

  function off(reason: string, lost = false) {
    if (over) return;
    stop();
    port.post({ type: 'off', reason, lost });
  }

  const fail = (error: unknown) => off(error instanceof Error ? error.message : String(error));

  function schedule() {
    if (timer !== undefined || !scene || !visible) return;
    if (!changed && (!running || state.still)) return;
    const wait = drawnAt === null ? 0 : drawnAt + FRAME_MS - performance.now();
    timer = setTimeout(frame, Math.max(0, wait));
  }

  function frame() {
    timer = undefined;
    if (!scene || !canvas) return;
    const now = performance.now();
    const moving = running && !state.still && !snap;
    if (moving && movedAt !== null) seconds += Math.min((now - movedAt) / 1000, MAX_STEP_S);
    movedAt = moving ? now : null;
    drawnAt = now;
    try {
      // Setting a canvas size clears it, so it waits for the frame that paints it again.
      if (resized) {
        canvas.width = size.width;
        canvas.height = size.height;
        scene.resize(size.width, size.height);
      }
      resized = changed = false;
      // Where nothing may move, the picture is the scene's chosen moment, not where it stopped.
      scene.draw(state.still || snap ? 0 : seconds);
      if (snap) {
        snap = false;
        if (running) apply();
      }
    } catch (error) {
      fail(error);
      return;
    }
    if (!announced) port.post({ type: 'drawn' });
    announced = true;
    schedule();
  }

  // A single frame has no later ones to ease over, so it takes the new state at once.
  const apply = () => scene?.update(running && !snap ? state : { ...state, still: true });

  function start(message: Extract<ToScene, { type: 'start' }>) {
    canvas = message.canvas;
    size = { width: message.width, height: message.height };
    ({ running, visible, state } = message);
    gl = openContext(canvas, false, () => off('context lost', true));
    scene = scenes[message.themeId](gl, running ? state : { ...state, still: true });
    schedule();
  }

  return (message) => {
    if (over) return;
    try {
      switch (message.type) {
        case 'start':
          start(message);
          break;
        case 'resize':
          // The size observer's first report repeats the start's size, which is nothing new.
          if (message.width === size.width && message.height === size.height) break;
          size = { width: message.width, height: message.height };
          resized = changed = true;
          schedule();
          break;
        case 'state':
          state = message.state;
          changed = true;
          if (!running) snap = true;
          apply();
          halt();
          schedule();
          break;
        case 'run':
          ({ running, visible } = message);
          // The time spent paused is not the picture's time.
          movedAt = null;
          if (scene && !scene.settled()) changed = true;
          apply();
          halt();
          schedule();
          break;
        case 'dispose':
          stop();
          gl?.getExtension('WEBGL_lose_context')?.loseContext();
          port.close();
          break;
      }
    } catch (error) {
      fail(error);
    }
  };
}
