import { type ReactNode, useEffect, useState } from 'react';
import {
  LibraryContext,
  type Model,
  State,
  useLibrary,
  useLoad,
} from '../../../packages/client/dashboard/library/common';
import { client } from '../../../packages/client/dashboard/library/data';
import { LibraryBridge } from '../../../packages/client/dashboard/library/machine';
import {
  type Navigation,
  NavigationContext,
  NetworkStoreContext,
} from '../../../packages/client/shell/seams';
import { createLibraryDemo } from '../stories/screens/dashboard/library-demo';
import '../../../packages/client/dashboard/library/library.css';

const navigation: Navigation = {
  place: { view: 'dashboard', section: 'library' },
  go() {},
  back() {},
  forward() {},
};

/** One part of the Library, with the network and files of the Library's own screens around it. */
export function LibraryStage({
  board = 'NT5_01',
  error: first = '',
  machines,
  children,
}: {
  board?: string;
  error?: string;
  /** Instead of this computer alone. */
  machines?: Model['machines'];
  children: ReactNode;
}) {
  const [{ store, bridge }] = useState(() => createLibraryDemo(board));
  const [api] = useState(() => client(store.cloud, 'n', bridge.sign));
  const [error, setError] = useState(first);
  const [left] = useState<Model['left']>(() => ({ current: undefined }));
  const library = useLoad('library', api.load, 'first');
  const local = useLoad('local', () => bridge.machine.status({ network: 'n' }), 'first');
  const dir = store.directory();
  if (!library.data || !local.data || !dir) return <State error={library.error ?? local.error} />;
  const model: Model = {
    ...library.data,
    api,
    dir,
    machine: bridge.machine,
    local: local.data,
    machines: machines ?? [
      { id: store.thisMachine ?? '', calls: bridge.machine, status: local.data },
    ],
    owner: true,
    canApprove: true,
    canEdit: true,
    canShare: true,
    query: '',
    filter: [],
    sort: 'default',
    busy: false,
    error,
    dismiss: () => setError(''),
    dialogs() {},
    left,
    version: 'first',
    refresh() {},
    run: (job) => {
      void job(() => true).catch((e) => setError(e instanceof Error ? e.message : 'Try again.'));
      return () => {};
    },
  };
  return (
    <LibraryBridge.Provider value={bridge}>
      <NetworkStoreContext.Provider value={store}>
        <NavigationContext.Provider value={navigation}>
          <LibraryContext.Provider value={model}>
            <div className="lib" style={{ position: 'absolute', inset: 'var(--gutter)' }}>
              {children}
            </div>
          </LibraryContext.Provider>
        </NavigationContext.Provider>
      </NetworkStoreContext.Provider>
    </LibraryBridge.Provider>
  );
}

/** What a component is given that the Library reads first. */
export function Loaded<T>({
  load,
  children,
}: {
  load(model: Model): Promise<T>;
  children(value: T, model: Model): ReactNode;
}) {
  const model = useLibrary();
  const [value, setValue] = useState<{ it: T }>();
  useEffect(() => void load(model).then((it) => setValue({ it })), []);
  return value ? children(value.it, model) : <State />;
}
