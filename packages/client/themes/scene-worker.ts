import { createLiquidNight } from './liquid-night/scene';
import type { FromScene, ToScene } from './scene';
import { createSceneRunner } from './scene-runner';

// The client is type-checked with the DOM's globals, whose `postMessage` is a window's.
const worker = self as unknown as {
  onmessage: (event: MessageEvent<ToScene>) => void;
  postMessage(message: FromScene): void;
  close(): void;
};

const receive = createSceneRunner(
  { 'liquid-night': createLiquidNight },
  { post: (message) => worker.postMessage(message), close: () => worker.close() },
);
worker.onmessage = ({ data }) => receive(data);
