import type { Permission } from '@conduit/protocol/network/access';
import type { Directory } from '@conduit/protocol/network/directory';
import type { LibraryChange } from '@conduit/protocol/network/library';
import { Book, Copy, File, Folder, RotateCw } from 'lucide-react';
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { onDemandViews } from '../../on-demand-view';
import { relativeTime } from '../../relative-time';
import { DashPanel } from '../../shell/dashboard-panel';
import {
  NavigationContext,
  type Place,
  type Section,
  type SectionHeader,
  useDirectory,
  useNetworkStore,
} from '../../shell/seams';
import type { LibraryChoice } from './browse';
import { ErrorMessage, Icon, LibraryContext, type Model, State, useLoad } from './common';
import { client, type Loaded, pending } from './data';
import { type FolderMachine, useOtherMachines } from './folder-machines';
import { type FolderPreview, LibraryBridge, type LibraryCopyCalls } from './machine';
import { libraryTabs } from './pages';
import { unanswered, wordsOf } from './refusal';
import { shown } from './shown';
import './library.css';

// The count beside Library is on the first page; what Library shows is not.
const view = onDemandViews(async () => {
  const parts = await Promise.all([
    import('./add-folder').then(({ AddFolder, Editor }) => ({ AddFolder, Editor })),
    import('./browse').then(({ Browse }) => ({ Browse })),
    import('./changes').then(({ Changes }) => ({ Changes })),
    import('./friction').then(({ Friction }) => ({ Friction })),
    import('./history').then(({ Compare, Erase, History }) => ({ Compare, Erase, History })),
    import('./machines').then(({ Machines }) => ({ Machines })),
    import('./pick-folder').then(({ PickFolder }) => ({ PickFolder })),
    import('./review').then(({ Review }) => ({ Review })),
  ]);
  const [add, browse, changes, friction, history, machines, pick, review] = parts;
  return {
    ...add,
    ...browse,
    ...changes,
    ...friction,
    ...history,
    ...machines,
    ...pick,
    ...review,
  };
});
const waits = () => <State />;
const AddFolder = view((code) => code.AddFolder);
const Editor = view((code) => code.Editor);
const Browse = view(
  (code) => code.Browse,
  () => alone(<State />),
);
const Changes = view((code) => code.Changes, waits);
const Friction = view((code) => code.Friction, waits);
const Compare = view((code) => code.Compare, waits);
const Erase = view((code) => code.Erase);
const History = view((code) => code.History, waits);
const Machines = view((code) => code.Machines, waits);
const PickFolder = view((code) => code.PickFolder);
const Review = view((code) => code.Review, waits);

const LocalFolders = lazy(async () => ({
  default: (await import('./local-folders')).LocalFolders,
}));
function LocalLibrary() {
  const back = useRef<(() => boolean) | null>(null);
  return (
    <Suspense fallback={<State />}>
      <div
        className="settings"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && back.current?.()) event.stopPropagation();
        }}
      >
        <LocalFolders
          titled={false}
          registerBack={(fn) => {
            back.current = fn;
          }}
        />
      </div>
    </Suspense>
  );
}
type Overlay =
  | 'local'
  | 'file'
  | 'upload'
  | 'friction'
  | { on: FolderMachine; preview?: FolderPreview };
const changed = 'conduit-library-updated';
/** How often the Cloud is tried again while the saved copy is on screen. */
const RECONNECT_MS = 5000;
/** The live Library, or this machine's copy of it while the Cloud can't be reached. */
async function read(api: ReturnType<typeof client>, copy?: LibraryCopyCalls): Promise<Loaded> {
  try {
    return await api.load();
  } catch (error) {
    if (!copy || !unanswered(error)) throw error;
    // Loaded when the Cloud first fails to answer.
    const { savedLibrary } = await import('./saved');
    const kept = await savedLibrary(copy, api.network);
    if (!kept) throw error;
    return kept;
  }
}
function useSource(reviewNetwork?: string) {
  const store = useNetworkStore(),
    listed = useDirectory(),
    bridge = useContext(LibraryBridge);
  const status = useSyncExternalStore(store.subscribe, () => store.status?.());
  const offline = status === 'offline';
  const [generation, setGeneration] = useState(0);
  // A window that came up without the Cloud has no list of networks. The copy has its own.
  const [kept, keep] = useState<Directory | null | undefined>(undefined);
  const wanted = !listed && offline;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the copy is asked again, as it can expire
  useEffect(() => {
    if (!wanted || !bridge.copy) {
      // It names a person, and after a sign-out the next one can be another.
      keep(undefined);
      return;
    }
    const { copy } = bridge;
    let live = true;
    void import('./saved')
      .then(({ savedDirectory }) => savedDirectory(copy))
      .then((found) => {
        if (live) keep(found);
      });
    return () => {
      live = false;
    };
  }, [wanted, bridge, generation]);
  const reading = wanted && !!bridge.copy && kept === undefined;
  const dir = listed ?? (wanted ? (kept ?? null) : null);
  const [chosen, pick] = useState(bridge.target?.network ?? '');
  const network =
    dir?.networks.find((n) => n.id === reviewNetwork) ??
    dir?.networks.find((n) => n.id === chosen) ??
    dir?.networks.find((n) => n.owner === dir.me) ??
    dir?.networks[0];
  const api = useMemo(
    () => client(store.cloud, network?.id ?? '', bridge.sign, bridge.enroll, bridge.openBrowser),
    [store.cloud, network?.id, bridge],
  );
  useEffect(() => {
    const update = () => setGeneration((n) => n + 1);
    window.addEventListener(changed, update);
    const timer = setInterval(update, 30000);
    return () => {
      window.removeEventListener(changed, update);
      clearInterval(timer);
    };
  }, []);
  return {
    api,
    store,
    status,
    reading,
    dir,
    network,
    pick,
    bridge,
    // A section stays mounted while another is shown, so losing the Cloud has to ask again itself.
    key: JSON.stringify([network?.id, dir?.me, dir?.revision, generation, offline]),
  };
}
/** How many changes wait for review. */
function useChangesCount({ api, key }: Pick<ReturnType<typeof useSource>, 'api' | 'key'>) {
  return useLoad(key, async () => (api.network ? (await api.changes()).filter(pending).length : 0))
    .data;
}
export function LibraryChangesCount() {
  const data = useChangesCount(useSource());
  return data ? <span className="dash__count">{data.toLocaleString()}</span> : null;
}
function useNav(): ReturnType<Section['useNav']> {
  return { badge: <LibraryChangesCount /> };
}
/** What isn't the file tree beside a file takes one panel. */
const alone = (node: ReactNode) => (
  <DashPanel surface="col-0" className="dash__panel--fill">
    {node}
  </DashPanel>
);

function useView(place: Place) {
  const page = place.view === 'dashboard' && place.section === 'library' ? place.page : undefined;
  const fromBell =
    place.view === 'dashboard' && place.section === 'library' ? place.review : undefined;
  const { api, store, status, reading, dir, network, pick, bridge, key } = useSource(
    fromBell?.network,
  );
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState<string[]>([]),
    [sort, setSort] = useState('default');
  const [modal, show] = useState<Overlay>(),
    [reviewed, setReviewed] = useState<{ change: LibraryChange; more: boolean }>(),
    [comparison, compare] = useState<{ title: string; left: number; right: number }>(),
    [erase, setErase] = useState<string>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [dialogs, setDialogs] = useState(0);
  const waiting = useChangesCount({ api, key });
  const tabs: NonNullable<SectionHeader['tabs']> = {
    selected: page ?? 'files',
    items: libraryTabs.map((tab) =>
      tab.id === 'changes' ? { ...tab, count: waiting || undefined } : tab,
    ),
  };
  const turn = useRef(0);
  const review = reviewed?.change;
  const nav = useContext(NavigationContext);
  const scope = JSON.stringify([network?.id, dir?.me, page]);
  const current = useRef(scope);
  const [prior, setPrior] = useState(scope);
  if (prior !== scope) {
    setPrior(scope);
    current.current = scope;
    setQuery('');
    setFilter([]);
    setSort('default');
    show(undefined);
    setReviewed(undefined);
    compare(undefined);
    setErase(undefined);
    setError('');
  }
  // Kept here and by whose Library it is, as the list goes away for a moment whenever neither the Cloud nor the copy answers.
  const [chosen, choose] = useState<{ of: string; choice: LibraryChoice }>();
  const whose = JSON.stringify([network?.id, dir?.me]);
  const root = useRef<HTMLDivElement>(null),
    left = useRef<string>(undefined);
  useEffect(() => {
    if (!review && left.current) root.current?.focus();
  }, [review]);
  const countDialogs = useCallback((n: 1 | -1) => setDialogs((open) => open + n), []);
  const target = fromBell ?? bridge.target;
  const opened = useRef<typeof target>(undefined);
  useEffect(() => {
    if (!target) {
      opened.current = undefined;
      return;
    }
    if (opened.current === target || api.network !== target.network) return;
    if (!('id' in target)) {
      opened.current = target;
      setErase(target.path);
      return;
    }
    let live = true;
    api.change(target.id).then(
      (change) => {
        if (!live) return;
        opened.current = target;
        if ('digest' in target && change.digest !== target.digest)
          setError('The change has been updated. Review it again.');
        else setReviewed({ change, more: false });
      },
      () => {
        if (live) setError('Change unavailable.');
      },
    );
    return () => {
      live = false;
    };
  }, [target, api]);
  const machine =
    store.thisMachine && dir?.machines.some((m) => m.id === store.thisMachine && m.owner === dir.me)
      ? bridge.machine
      : undefined;
  const result = useLoad(
    scope,
    async () => (api.network ? read(api, bridge.copy) : undefined),
    key,
  );
  // A copy that has since expired fails like any other answer, and is not kept on screen.
  const lapsed = result.error && result.data?.savedAt !== undefined;
  // What somebody is typing in a dialog is theirs: it stays, over an empty Library.
  const bare =
    dialogs && result.data ? { ...result.data, entries: [], collections: [] } : undefined;
  const data = lapsed ? bare : result.data;
  const savedAt = data?.savedAt;
  const live = savedAt === undefined;
  const source = useMemo(() => {
    const { copy } = bridge;
    if (live || !copy) return api;
    return {
      ...api,
      file: (_: number, path: string) => copy.copyFile({ network: api.network, path }),
    };
  }, [api, bridge, live]);
  const local = useLoad(
    scope,
    async () => (api.network ? machine?.status({ network: api.network }) : undefined),
    key,
  );
  const others = useOtherMachines(network?.id ?? '', dir?.me ?? '', !page, key);
  const machines: FolderMachine[] =
    machine && store.thisMachine
      ? [{ id: store.thisMachine, calls: machine, status: local.data }, ...others]
      : others;
  const refresh = () => window.dispatchEvent(new Event(changed));
  const retry = () => {
    store.retry();
    refresh();
  };
  useEffect(() => {
    if (live) return;
    const timer = setInterval(() => window.dispatchEvent(new Event(changed)), RECONNECT_MS);
    return () => clearInterval(timer);
  }, [live]);
  function run(job: (wanted: () => boolean) => Promise<unknown>) {
    if (busy) return () => {};
    const mine = ++turn.current;
    const latest = () => turn.current === mine;
    const wanted = () => latest() && current.current === scope;
    setBusy(true);
    setError('');
    void job(wanted)
      .catch((e) => {
        if (wanted())
          setError(e instanceof DOMException && e.name === 'AbortError' ? '' : wordsOf(e));
      })
      .finally(() => {
        if (latest()) setBusy(false);
      });
    return () => {
      if (!latest()) return;
      turn.current++;
      setBusy(false);
      setError('');
    };
  }
  const title = 'Library';
  // Signed in with no directory yet is not signed out.
  if (!network && (status === 'loading' || reading))
    return { header: { title, tabs }, split: true, content: alone(<State />) };
  if (!network && store.thisMachine)
    return { header: { title, tabs }, split: true, content: alone(<LocalLibrary />) };
  if (!data || !network || !dir)
    return {
      header: { title, tabs },
      split: true,
      content: alone(
        <div className="lib-failed">
          <State error={result.error} empty={!network ? 'No network' : undefined} />
          {result.error && (
            <Icon name="Retry" onClick={retry}>
              <RotateCw size={14} />
            </Icon>
          )}
        </div>,
      ),
    };
  const owner = live && network.owner === dir.me;
  const role = dir.people.find((p) => p.id === dir.me)?.roles.find((r) => r.network === network.id);
  const can = (permission: Permission) =>
    live &&
    (owner || !!data.roles.find((r) => r.id === role?.role)?.permissions.includes(permission));
  const model: Model = {
    ...data,
    version: key,
    api: source,
    dir,
    owner,
    canEdit: can('library.propose'),
    canShare: can('library.collections'),
    canApprove: can('library.approve'),
    machine: live ? machine : undefined,
    local: live ? local.data : undefined,
    machines: live ? machines : [],
    query,
    filter,
    sort,
    busy,
    error,
    dismiss: () => setError(''),
    dialogs: countDialogs,
    left,
    refresh,
    run,
  };
  const close = () => show(undefined);
  const open = (change: LibraryChange, more = false) => {
    if (current.current === scope) {
      close();
      compare(undefined);
      left.current = undefined;
      setReviewed({ change, more });
    }
  };
  const leave = () => {
    if (current.current !== scope) return;
    left.current = review?.id;
    setReviewed(undefined);
    if (fromBell) {
      pick(fromBell.network);
      nav?.go({ view: 'dashboard', section: 'library', page: 'changes' });
    }
    refresh();
  };
  const done = () => {
    leave();
    if (reviewed?.more && current.current === scope)
      nav?.go({ view: 'dashboard', section: 'library', page: 'changes' });
  };
  function folder(on: FolderMachine, from: { existing?: string; root?: string } = {}) {
    return run(async (wanted) => {
      const preview = await on.calls.folder({ network: api.network, ...from });
      if (!preview || !wanted()) return;
      show({ on, preview });
    });
  }
  const types =
    page === 'changes'
      ? ['Pending', 'Out of date', 'Approved', 'Declined', 'Withdrawn']
      : page === 'friction'
        ? ['Open', 'Handled']
        : page === 'history'
          ? ['People', 'Agents', 'Folders']
          : page === 'machines'
            ? []
            : ['Skills', 'Instructions', 'Documents'];
  const header: { -readonly [K in keyof SectionHeader]: SectionHeader[K] } = {
    title: comparison ? shown(comparison.title) : title,
  };
  if (comparison) header.back = () => compare(undefined);
  else if (!review) header.tabs = tabs;
  if (!comparison && page !== 'machines') {
    header.search = { text: query, change: setQuery };
    header.filter = {
      groups: [
        {
          id: 'type',
          label: 'Show',
          options: types.map((label) => ({ value: label, label })),
          picked: filter,
        },
      ],
      change: (_, values) => setFilter([...values]),
      clear: () => setFilter([]),
    };
    header.sort = {
      value: sort,
      options: [
        { label: page ? 'Newest' : 'Collection', value: 'default' },
        { label: 'Name', value: 'name' },
        { label: page ? 'Oldest' : 'Reverse', value: 'reverse' },
      ],
      pick: setSort,
    };
  }
  if (!page && model.canEdit)
    header.add = {
      label: 'Add',
      menu: [
        { label: 'New file', icon: <File size={15} />, onClick: () => show('file') },
        { label: 'Upload', icon: <Copy size={15} />, onClick: () => show('upload') },
        ...machines.map((on) => ({
          key: on.id,
          label: on.browse ? `Folder on ${shown(on.browse.name)}…` : 'Folder…',
          icon: <Folder size={15} />,
          disabled: !!on.browse?.unavailable,
          title: on.browse?.unavailable,
          onClick: () => (on.browse ? show({ on }) : folder(on)),
        })),
        ...machines.flatMap((on) =>
          (on.status?.imports ?? []).map((item) => ({
            key: `${on.id} ${item.id}`,
            label: shown(item.name),
            detail: on.browse && shown(on.browse.name),
            onClick: () => folder(on, { existing: item.id }),
          })),
        ),
      ],
    };
  if (!page && dir.networks.length > 1)
    header.menu = dir.networks.map((n) => ({
      label: shown(n.name),
      checked: n.id === network.id,
      onClick: () => pick(n.id),
    }));
  if (!page && store.thisMachine)
    header.menu = [
      ...(header.menu ?? []),
      { label: 'Local folders', onClick: () => show('local') },
    ];
  if (modal === 'local')
    return {
      header: { title: 'Local folders', actions: [{ label: 'Library', run: close }] },
      split: true,
      content: alone(<LocalLibrary />),
    };
  if (page === 'history' && owner && !comparison)
    header.menu = [{ label: 'Erase from history…', danger: true, onClick: () => setErase('') }];
  if (page === 'friction' && live) header.add = { label: 'Add entry', run: () => show('friction') };
  if (comparison) {
    const { left } = comparison;
    if (model.canEdit && left)
      header.actions = [
        { label: `Restore ${left}`, run: () => run(async () => open(await api.restore(left, []))) },
      ];
    header.menu = [
      { label: 'History', onClick: () => compare(undefined) },
      ...(owner
        ? [{ label: 'Erase from history…', danger: true, onClick: () => setErase('') }]
        : []),
    ];
  }
  // Browsing lays out its own panels.
  const browsing = !page && !review && !comparison;
  return {
    header,
    split: true,
    content: (
      <LibraryContext.Provider value={model}>
        <DashPanel
          surface={browsing ? null : 'col-0'}
          className={browsing ? 'lib' : 'lib dash__panel--fill'}
          key={scope}
          aria-busy={busy}
          ref={root}
          tabIndex={-1}
        >
          {savedAt !== undefined && !page && !review && !comparison && (
            <div className="lib-saved">
              <span className="lib-muted">Last updated {relativeTime(savedAt)}</span>
              <Icon name="Retry" onClick={retry}>
                <RotateCw size={14} />
              </Icon>
            </div>
          )}
          {result.error && (
            <div role="alert" className="lib-muted">
              {result.error}
            </div>
          )}
          {error && !dialogs && <ErrorMessage message={error} close={model.dismiss} />}
          {review ? (
            <Review key={review.id} change={review} done={done} back={leave} open={open} />
          ) : comparison ? (
            <Compare {...comparison} update={compare} erase={setErase} />
          ) : page === 'history' ? (
            <History compare={compare} open={open} />
          ) : page === 'changes' ? (
            <Changes open={open} />
          ) : page === 'machines' ? (
            <Machines />
          ) : page === 'friction' ? (
            <Friction adding={modal === 'friction'} close={close} open={open} />
          ) : (
            <Browse
              choice={chosen?.of === whose ? chosen.choice : { path: '' }}
              choose={(choice) => choose({ of: whose, choice })}
              open={open}
              erase={setErase}
              folder={(on, existing) => folder(on, { existing })}
            />
          )}
          {typeof modal === 'object' && modal.preview ? (
            <AddFolder preview={modal.preview} on={modal.on} close={close} open={open} />
          ) : typeof modal === 'object' && modal.on.browse ? (
            <PickFolder
              machine={modal.on.browse}
              choose={(root) => folder(modal.on, { root })}
              close={close}
            />
          ) : modal === 'file' || modal === 'upload' ? (
            <Editor upload={modal === 'upload'} close={close} open={open} />
          ) : null}
          {erase !== undefined && (
            <Erase
              path={erase}
              initial={
                bridge.target?.action === 'erase' && bridge.target.path === erase
                  ? bridge.target.paths
                  : undefined
              }
              close={() => setErase(undefined)}
              done={() => {
                setErase(undefined);
                compare(undefined);
                refresh();
              }}
            />
          )}
        </DashPanel>
      </LibraryContext.Provider>
    ),
  };
}
export const librarySection: Section = {
  id: 'library',
  icon: <Book size={17} />,
  label: 'Library',
  useNav,
  useView,
};
