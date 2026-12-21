import { afterEach, expect, it, vi } from 'vitest';
import { showOsNotification } from '../../electron/os-notification';

const native = vi.hoisted(() => ({
  on: vi.fn(),
  show: vi.fn(),
  supported: vi.fn(() => true),
}));
vi.mock('electron', () => ({
  Notification: class {
    static isSupported = native.supported;
    on = native.on;
    show = native.show;
  },
}));

const electron = Object.defineProperty({}, 'Notification', {
  enumerable: true,
  get: () => class {},
});
const app = {
  evaluate: async (evaluate: (module: object, arg: unknown) => unknown, arg?: unknown) =>
    evaluate(electron, arg),
  async evaluateHandle<T, Args extends unknown[]>(
    evaluate: (module: object, ...args: Args) => Promise<T>,
    ...args: Args
  ) {
    const result = evaluate(electron, ...args);
    const value = await result;
    if (value !== undefined) {
      expect(Reflect.get(globalThis, '__conduitSpySnapshot')).toBe(result);
      expect(typeof value).toBe('string');
    }
    return { jsonValue: async () => value, dispose() {} };
  },
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, '__conduitMainPatchAcknowledgement');
  Reflect.deleteProperty(globalThis, '__conduitE2eNotification');
  Reflect.deleteProperty(globalThis, '__notificationClicks');
  Reflect.deleteProperty(globalThis, '__spyCalls');
  Reflect.deleteProperty(globalThis, '__conduitSpySnapshot');
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('installs the shared recorder without redefining the Electron export', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(electron, 'Notification');
  expect(descriptor?.configurable).toBe(false);
  vi.stubEnv('CONDUIT_HC_BINARY', 'unit-test-hc');
  vi.stubEnv('CONDUIT_E2E', '1');
  const { clearSpyCalls, clickNotification, getSpyCalls, spyMain } = await import(
    '../e2e/harness.mjs'
  );
  await spyMain(app, [{ api: 'Notification' }]);
  await spyMain(app, [{ api: 'Notification' }]);
  expect(globalThis).toHaveProperty('__conduitE2eNotification', expect.any(Function));
  expect(Object.getOwnPropertyDescriptor(electron, 'Notification')).toEqual(descriptor);

  const clicked = vi.fn();
  showOsNotification('build finished on studio', clicked);
  expect(await getSpyCalls(app)).toEqual([
    expect.objectContaining({
      api: 'Notification',
      args: [{ title: 'Conduit', body: 'build finished on studio' }],
    }),
  ]);
  expect(globalThis).toHaveProperty('__conduitSpySnapshot', expect.any(Promise));
  expect(native.supported).not.toHaveBeenCalled();
  expect(native.show).not.toHaveBeenCalled();
  await clickNotification(app, 'build finished on studio');
  expect(clicked).toHaveBeenCalledTimes(1);
  await clearSpyCalls(app);
  expect(await getSpyCalls(app)).toEqual([]);
  await expect(clickNotification(app, 'build finished on studio')).rejects.toThrow(
    'No recorded notification',
  );
});

it('uses native support and click handling outside E2E', () => {
  const recorder = vi.fn();
  vi.stubGlobal('__conduitE2eNotification', recorder);
  vi.stubEnv('CONDUIT_E2E', undefined);
  const clicked = vi.fn();

  native.supported.mockReturnValueOnce(false);
  showOsNotification('unsupported', clicked);
  expect(native.show).not.toHaveBeenCalled();
  showOsNotification('build finished', clicked);
  expect(native.on).toHaveBeenCalledExactlyOnceWith('click', clicked);
  expect(native.show).toHaveBeenCalledTimes(1);
  expect(recorder).not.toHaveBeenCalled();
});
