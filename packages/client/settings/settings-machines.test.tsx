// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { createFakeNetwork, demoDirectory, MACHINES, withOffline } from '../dashboard/network.fake';
import { NetworkStoreContext } from '../shell/seams';
import { useSettingsMachines } from './settings-machines';

it('offers the person’s own other machines, and says which can’t answer', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const offline = withOffline(demoDirectory, MACHINES.mac);
  const directory = {
    ...offline,
    machines: offline.machines.map((machine) =>
      machine.id === MACHINES.workstation ? { ...machine, remoteAccess: false } : machine,
    ),
  } as typeof demoDirectory;
  let machines: ReturnType<typeof useSettingsMachines> = [];
  function Probe() {
    machines = useSettingsMachines();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const { store } = createFakeNetwork({ directory, thisMachine: MACHINES.laptop });
  await act(async () =>
    root.render(
      <NetworkStoreContext value={store}>
        <Probe />
      </NetworkStoreContext>,
    ),
  );
  expect(machines).toEqual([
    {
      machineId: MACHINES.workstation,
      name: 'Workstation',
      state: 'down',
      remoteAccess: false,
      version: '0.83.0',
    },
    { machineId: MACHINES.mac, name: 'Mac', state: 'down', remoteAccess: true, version: '0.83.0' },
  ]);
  await act(async () => root.unmount());
});
