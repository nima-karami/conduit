import { afterAll, vi } from 'vitest';

// A module still on its way when a file's last test ends fails the whole run: the client's bridge
// fetches its stand-in host on the first message, and a short test is over before that lands.
afterAll(() => vi.dynamicImportSettled(), 60_000);

// The build names the live Cloud. No test may reach it.
vi.mock('../../build/cloud.json', () => ({ default: { cloudOrigin: null } }));
