import { chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { soon, startEngine, workbench } from '../../../../test/integration/engine/network-engine';

it.skipIf(process.platform === 'win32')(
  'repairs private permissions for the current engine on restart',
  async () => {
    const engine = await startEngine();
    const { machine, client } = await engine.join();
    const folder = join(engine.userData, 'network', 'sessions', machine);
    const database = join(folder, 'activity.sqlite');
    await engine.restart(() => {
      chmodSync(folder, 0o755);
      chmodSync(database, 0o644);
    });
    await vi.waitFor(
      () => {
        expect(statSync(folder).mode & 0o777).toBe(0o700);
        expect(statSync(database).mode & 0o777).toBe(0o600);
      },
      { ...soon, timeout: 2000 },
    );
    await workbench(engine.cloud.connect(client), machine);
  },
);
