import { type ReactNode, useMemo, useState } from 'react';
import type { createFakeNetwork } from '../../../packages/client/dashboard/network.fake';
import { SECTIONS } from '../../../packages/client/dashboard/sections';
import { DashboardFrame } from '../../../packages/client/shell/dashboard-frame';
import type { DashboardPlace } from '../../../packages/client/shell/navigation';
import {
  DialogsContext,
  type Navigation,
  NavigationContext,
  NetworkStoreContext,
} from '../../../packages/client/shell/seams';

type FakeNetwork = Pick<ReturnType<typeof createFakeNetwork>, 'store' | 'dialogs'>;

/** The real Dashboard over a fake network, starting at one place. */
export function DashboardStage({ network, at }: { network: FakeNetwork; at: DashboardPlace }) {
  const [place, setPlace] = useState(at);
  const navigation = useMemo(
    (): Navigation => ({
      place,
      go: (to) => to.view === 'dashboard' && setPlace(to),
      back() {},
      forward() {},
    }),
    [place],
  );
  return (
    <NetworkStoreContext value={network.store}>
      <NavigationContext value={navigation}>
        <DialogsContext value={network.dialogs}>
          <div style={{ display: 'flex', height: '100vh' }}>
            <DashboardFrame
              place={place}
              shown
              tools={{ needsYou: null, you: null }}
              sections={SECTIONS}
            />
          </div>
        </DialogsContext>
      </NavigationContext>
    </NetworkStoreContext>
  );
}

/** One piece of the Dashboard by itself, with the network it reads. */
export function NetworkStage({ network, children }: { network: FakeNetwork; children: ReactNode }) {
  const navigation: Navigation = {
    place: { view: 'dashboard', section: 'agents' },
    go() {},
    back() {},
    forward() {},
  };
  return (
    <NetworkStoreContext value={network.store}>
      <NavigationContext value={navigation}>
        <DialogsContext value={network.dialogs}>{children}</DialogsContext>
      </NavigationContext>
    </NetworkStoreContext>
  );
}
