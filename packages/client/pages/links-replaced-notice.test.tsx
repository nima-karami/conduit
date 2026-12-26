// @vitest-environment jsdom
import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { act, useCallback, useReducer, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { docsReducer, initialDocs } from '../editor/docs';
import { nextOverlayId, registerOverlay, unregisterOverlay } from '../overlays/overlay-store';
import { PermissionsUpgradeDialog } from '../permissions/permissions-upgrade-dialog';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { LinksReplacedNotice } from './links-replaced-notice';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
let root: Root;
const NOTICE: LinksReplaced = {
  machines: [{ id: 'w', name: 'Workstation', system: 'linux' }],
  people: [{ id: 'sam', name: 'Sam' }],
  undelivered: [],
  rules: [],
  unreadable: [],
};
const ok = <T,>(value: T) => ({ ok: true, value }) as const;
const get = vi.fn(async () => ok<LinksReplaced | null>(NOTICE));
const dismiss = vi.fn(async (_: string | null) => ok<LinksReplaced | null>(null));
let setSignInDialog: (open: boolean) => void = () => {};
const signIn = vi.fn(() => setSignInDialog(true));
let auth: DesktopStatus | null = null;
const subscribers = new Set<() => void>();
const account = {
  status: () => auth,
  subscribe(fn: () => void) {
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  },
};
function setAuth(state: DesktopStatus['state']) {
  auth = { state } as DesktopStatus;
  for (const notify of subscribers) notify();
}
function Desktop() {
  const [signingIn, setSigningIn] = useState(false);
  setSignInDialog = setSigningIn;
  return (
    <LinksReplacedNotice
      calls={calls}
      signIn={signIn}
      signingIn={signingIn}
      account={account}
      permissionUpgradeReady
    />
  );
}
const closeSignInDialog = () => act(async () => setSignInDialog(false));
async function renderReader(me: string | null) {
  await act(async () =>
    root.render(
      <NetworkStoreContext value={network(me)}>
        <Desktop />
      </NetworkStoreContext>,
    ),
  );
}

function network(me: string | null): NetworkStore {
  const directory = me ? { me, machines: [], networks: [], people: [], spaces: [] } : null;
  return {
    ...createSignedOutNetwork(),
    origin: 'https://cloud.test',
    thisMachine: 'laptop',
    status: () => (me ? 'online' : 'signed-out'),
    directory: () => directory as never,
  };
}
const calls = { get, dismiss };
function Upgrade() {
  const [state, dispatch] = useReducer(docsReducer, initialDocs, (empty) => {
    const local = docsReducer(empty, {
      type: 'open',
      kind: 'file',
      path: '/local.txt',
      sessionId: 's',
      shown: 's',
    });
    return docsReducer(local, {
      type: 'open',
      kind: 'connection',
      path: 'old-machine',
      sessionId: 's',
      shown: 's',
    });
  });
  const close = useCallback(() => dispatch({ type: 'closeRetiredLinks' }), []);
  return (
    <>
      <output>{state.docs.map((doc) => doc.path).join(',')}</output>
      <LinksReplacedNotice calls={calls} closeRetiredTabs={close} permissionUpgradeReady />
    </>
  );
}
async function start(me: string | null, upgrade = false) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <NetworkStoreContext value={network(me)}>
        {upgrade ? (
          <Upgrade />
        ) : (
          <LinksReplacedNotice calls={{ get, dismiss }} signIn={signIn} permissionUpgradeReady />
        )}
      </NetworkStoreContext>,
    ),
  );
}
const dialog = () => document.querySelector('[role="dialog"]');
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')]
      .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)
      ?.click(),
  );
beforeEach(() => {
  localStorage.clear();
  auth = null;
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

it('opens once on this computer and stays closed for a second signed-in person', async () => {
  await start('alex');
  expect(dialog()?.textContent).toContain('Workstation');
  await press('Later');
  expect(dialog()).toBeNull();
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  await start('sam');
  expect(dialog()).toBeNull();
});

it('stays closed after Later when a sign-in starts elsewhere', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  expect(dialog()?.textContent).toContain('Sign in');
  await press('Later');
  await act(async () => setAuth('waiting'));
  await act(async () => setAuth('signed-in'));
  await renderReader('alex');
  expect(dialog()).toBeNull();
});

it('continues its own sign-in once with Invite and stays closed for a later sign-in', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  await press('Sign in');
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  await act(async () => setAuth('waiting'));
  expect(dialog()).toBeNull();
  await act(async () => setAuth('signed-in'));
  await closeSignInDialog();
  await renderReader('alex');
  expect(dialog()?.textContent).toContain('Invite');
  await press('Later');
  await renderReader('sam');
  expect(dialog()).toBeNull();
});

it('stays closed after a cancelled sign-in even if sign-in starts elsewhere later', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  await press('Sign in');
  await act(async () => setAuth('waiting'));
  await act(async () => setAuth('signed-out'));
  await closeSignInDialog();
  expect(dialog()).toBeNull();
  await act(async () => setAuth('waiting'));
  await act(async () => setAuth('signed-in'));
  await renderReader('alex');
  expect(dialog()).toBeNull();
});

it('continues after a failed attempt that is tried again in the same dialog', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  await press('Sign in');
  await act(async () => setAuth('starting'));
  await act(async () => setAuth('signed-out'));
  await act(async () => setAuth('waiting'));
  await act(async () => setAuth('signed-in'));
  await closeSignInDialog();
  await renderReader('alex');
  expect(dialog()?.textContent).toContain('Invite');
});

it('continues when the browser finishes after the sign-in dialog was closed', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  await press('Sign in');
  await act(async () => setAuth('waiting'));
  await closeSignInDialog();
  await act(async () => setAuth('signed-in'));
  await renderReader('alex');
  expect(dialog()?.textContent).toContain('Invite');
});

it('stays closed when its sign-in dialog is closed before anything started', async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderReader(null);
  await press('Sign in');
  await closeSignInDialog();
  await act(async () => setAuth('waiting'));
  await act(async () => setAuth('signed-in'));
  await renderReader('alex');
  expect(dialog()).toBeNull();
});

it('drops one row, and closes with the last', async () => {
  dismiss.mockResolvedValueOnce(ok({ ...NOTICE, people: [] }));
  await start('alex');
  await press('Dismiss Sam');
  expect(dismiss).toHaveBeenLastCalledWith('sam');
  expect(dialog()?.textContent).not.toContain('Sam');
  await press('Dismiss Workstation');
  expect(dialog()).toBeNull();
});

it('waits for a dialog that is open, and shows nothing when nothing was lost', async () => {
  const other = nextOverlayId();
  registerOverlay(other, 'modal', () => {});
  await start('alex');
  expect(dialog()).toBeNull();
  await act(async () => unregisterOverlay(other));
  expect(dialog()).not.toBeNull();
  await act(async () => root.unmount());
  localStorage.clear();
  get.mockResolvedValueOnce(ok(null));
  await start('alex');
  expect(dialog()).toBeNull();
});

it('closes an open retired link tab and shows one upgrade notice', async () => {
  await start('alex', true);
  expect(document.querySelector('output')?.textContent).toBe('/local.txt');
  expect(dialog()?.textContent).toContain('Links are now your network');
  await press('Later');
  expect(dialog()).toBeNull();
  expect(document.querySelector('output')?.textContent).toBe('/local.txt');
});

it('waits for a late permissions migration and marks the links notice seen only after Done', async () => {
  const context = network('alex');
  let publishMigration: () => void = () => {};
  function Startup() {
    const [phase, setPhase] = useState<'loading' | 'migration' | 'ready'>('loading');
    publishMigration = () => setPhase('migration');
    return (
      <>
        {phase === 'migration' && (
          <PermissionsUpgradeDialog
            migration={{ migratedFrom: 'v0.64', offeredSessionIds: [], acknowledged: false }}
            editToken="v1"
            acknowledge={async () => ({ ok: true })}
            sessions={{}}
            onReview={() => {}}
            onReviewSession={() => {}}
            onDone={() => setPhase('ready')}
          />
        )}
        <LinksReplacedNotice calls={calls} permissionUpgradeReady={phase === 'ready'} />
      </>
    );
  }
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <NetworkStoreContext value={context}>
        <Startup />
      </NetworkStoreContext>,
    ),
  );
  expect(get).toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(localStorage.getItem('conduit.links-replaced.seen')).toBeNull();
  await act(async () => publishMigration());
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain('Permissions have a new home');
  expect(localStorage.getItem('conduit.links-replaced.seen')).toBeNull();
  await press('Done');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain('Links are now your network');
  expect(localStorage.getItem('conduit.links-replaced.seen')).toBe('true');
});
