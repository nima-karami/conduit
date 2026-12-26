import { expect, it, vi } from 'vitest';
import { createEngineLibrary } from './engine-library';

const libraries = vi.hoisted(() => [] as { close(): Promise<void>; closed(): void }[]);
vi.mock('../../library/compose', () => ({
  composeLibrary() {
    let closed = () => {};
    const done = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const close = vi.fn(() => done);
    libraries.push({ close, closed });
    return { module: { start: async () => {}, close, tools: {} } };
  },
}));
type Deps = Parameters<typeof createEngineLibrary>[0];

it('opens the next Library only once the last has let go of its files, and closes the last one too', async () => {
  let cloud: ReturnType<Deps['cloud']> = { library: vi.fn() };
  let changed: Parameters<Deps['network']['onEvent']>[0] = () => {};
  const library = createEngineLibrary({
    cloud: () => cloud,
    network: {
      self: () => null,
      networks: () => [],
      onEvent(listener) {
        changed = listener;
        return () => {};
      },
    },
    sessions: {
      running: () => [],
      all: () => [],
      roots: () => [],
      role: () => '',
      space: () => null,
    },
    directory: '/library',
    signedIn: { current: () => null, onChange: () => () => {} },
    changed: () => {},
    warn: vi.fn(),
  });
  await vi.waitFor(() => expect(library.tools()).not.toBeNull());
  cloud = { library: vi.fn() };
  changed(null);
  await vi.waitFor(() => expect(libraries[0].close).toHaveBeenCalledOnce());
  await new Promise((resolve) => setImmediate(resolve));
  expect(libraries).toHaveLength(1);
  libraries[0].closed();
  await vi.waitFor(() => expect(library.tools()).not.toBeNull());
  expect(libraries).toHaveLength(2);

  const ended = vi.fn();
  const closing = library.close().then(ended);
  await vi.waitFor(() => expect(libraries[1].close).toHaveBeenCalledOnce());
  await new Promise((resolve) => setImmediate(resolve));
  expect(ended).not.toHaveBeenCalled();
  libraries[1].closed();
  await closing;
});
