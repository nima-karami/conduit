import { split } from '@conduit/workspace/contracts/machine-id';
import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { personAsks } from '../bridge';
import { EDITOR_NAV_OPS, type NavEntry } from '../editor/editor-nav';
import type { ApplyResult, NavOps } from '../navigation/nav-history';
import { canNavigate, type NavHistoryDeps, useNavHistory } from '../navigation/use-nav-history';
import { isTerminalEntry, isTypingEntry } from '../typing-guard';
import { useCompactEditorNavigation } from './compact-editor-navigation';
import { takeReturnPlace } from './passkey';
import type { Navigation, NetworkStore, PhoneSurface, Place, ViewPlace } from './seams';

export type View = ViewPlace['view'];
export type DashboardPlace = Extract<Place, { view: 'dashboard' }>;
type EditorPlace = Extract<Place, { view: 'editor' }>;

/** A stop in the one history: a document in Editor, or a whole place. */
export type NavStop = NavEntry | { place: ViewPlace };

const HOME: DashboardPlace = { view: 'dashboard', section: 'agents' };

function editorStop(session: string | null, phone?: PhoneSurface): EditorPlace {
  return { view: 'editor', session: phone === 'agents' ? null : session, ...(phone && { phone }) };
}

/** Equal for equal places. Also what the frame remembers scroll positions by. */
export function placeKey(place: ViewPlace): string {
  if (place.view === 'editor')
    return JSON.stringify([place.view, place.session, place.phone ?? null]);
  const within =
    place.section === 'agents'
      ? place.space
      : place.section === 'machines'
        ? place.machine
        : place.section === 'people' && typeof place.page === 'object'
          ? ['person', place.page.person]
          : place.page;
  return JSON.stringify([place.section, within ?? null]);
}

const isPlace = (stop: NavStop): stop is { place: ViewPlace } => 'place' in stop;

/** A stop that belongs to the account: Dashboard, and whatever is on another machine. */
function needsAccount(stop: NavStop): boolean {
  const place: ViewPlace = isPlace(stop) ? stop.place : { view: 'editor', session: stop.sessionId };
  if (place.view === 'dashboard') return true;
  const { session } = place;
  return session !== null && split(session).machine !== null;
}

function stops(docs: (a: NavEntry, b: NavEntry) => boolean): (a: NavStop, b: NavStop) => boolean {
  return (a, b) => {
    if (isPlace(a)) return isPlace(b) && placeKey(a.place) === placeKey(b.place);
    return !isPlace(b) && docs(a, b);
  };
}
const NAV_OPS: NavOps<NavStop> = {
  sameTarget: stops(EDITOR_NAV_OPS.sameTarget),
  coalesces: stops(EDITOR_NAV_OPS.coalesces),
  absorb: (into, next) =>
    isPlace(into) || isPlace(next) ? next : EDITOR_NAV_OPS.absorb(into, next),
};

interface Views {
  /** Null until this run has one. */
  view: View | null;
  dashboard: DashboardPlace;
  /** Seen signed out and not signed in since. */
  signedOut: boolean;
  phone?: PhoneSurface;
}

/** Network core §2.4: Dashboard opens after sign-in; later the last view does. */
function settle(
  views: Views,
  status: ReturnType<NetworkStore['status']>,
  lastView: View | undefined,
): Views {
  if (status === 'signed-out') {
    return views.signedOut ? views : { view: null, dashboard: HOME, signedOut: true };
  }
  if (views.signedOut) {
    return status === 'loading' ? views : { ...views, view: 'dashboard', signedOut: false };
  }
  return views.view === null && lastView ? { ...views, view: lastView } : views;
}

/** The person works in a text or a terminal. A key still held from a shortcut is no work. */
function writes({ key, repeat, target }: KeyboardEvent): boolean {
  if (repeat || ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'].includes(key)) return false;
  return target instanceof Element && (isTypingEntry(target) || isTerminalEntry(target));
}

/** What Editor does for the history. */
export interface EditorHistory {
  /** The open document with its cursor; null on the agent's terminal. */
  currentDoc(): NavEntry | null;
  isLive(entry: NavEntry): boolean;
  isOnScreen(entry: NavEntry): boolean;
  apply(entry: NavEntry): Promise<ApplyResult>;
  hasSession(id: string): boolean;
  /** Waits for an agent this window doesn't hold yet. False: it isn't coming. */
  attachSession(id: string): Promise<boolean>;
  /** Shows this agent the way it was left and gives it the keyboard. */
  openSession(id: string): void;
  /** Settings lie over both views, so they are no stop in the history. */
  openSettings(section: Extract<Place, { view: 'settings' }>['section'], machine?: string): void;
}

export interface AppNavigation {
  navigation: Navigation;
  view: View;
  /** Where Dashboard is, shown or not. */
  dashboard: DashboardPlace;
  signedIn: boolean;
  /** False while the view a person left last is still on its way. */
  settled: boolean;
  canBack: boolean;
  canForward: boolean;
  /** The view switch: each view comes back as it was left, and focus stays where it is. */
  show(view: View): void;
  /** True as soon as Editor is asked for, before the next render. */
  editorShown(): boolean;
  /** Editor comes forward. Phone agent picks also become stops in the history. */
  showSession(id: string): void;
  /** The person opened this document: Editor comes forward with it. */
  recordNav(to: NavEntry): void;
  recordJump(from: NavEntry, to: NavEntry): void;
}

export function useAppNavigation(
  network: NetworkStore,
  session: string | null,
  editor: RefObject<EditorHistory>,
  /** Shows while the last view isn't known. Without a connection a browser's Editor is empty. */
  meanwhile: View = 'editor',
  compact = false,
  browser = false,
): AppNavigation {
  const status = useSyncExternalStore(network.subscribe, network.status);
  const lastView = useSyncExternalStore(network.subscribe, network.preferences)?.lastView;
  const [stored, setStored] = useState<Views>({ view: null, dashboard: HOME, signedOut: false });
  const views = settle(stored, status, lastView);
  if (views !== stored) setStored(views);
  const signedIn = !views.signedOut;
  const chosen = views.view ?? (signedIn ? meanwhile : 'editor');
  const phone = compact ? (session === null ? 'agents' : (views.phone ?? 'agents')) : undefined;
  // A phone has no Editor without a picked agent: its agent list is Dashboard's (NT6_01).
  const listed = signedIn && phone === 'agents';
  const view = listed ? 'dashboard' : chosen;
  const dashboard = listed && chosen === 'editor' ? HOME : views.dashboard;

  // Producers run several steps in one tick, so they read what was asked for, not what is rendered.
  const now = useRef({ view, dashboard, signedIn, session, phone });
  const undecided = useRef(true);
  undecided.current = views.view === null;
  now.current = { view, dashboard, signedIn, session, phone };
  const editorPlace = useCallback((): EditorPlace => {
    const { session, phone } = now.current;
    return editorStop(session, phone);
  }, []);

  // An agent that is still attaching must not pull the person back from where they went since.
  const steps = useRef(0);
  const change = useCallback(
    (to: { view: View; dashboard?: DashboardPlace; phone?: PhoneSurface }) => {
      steps.current += 1;
      if (now.current.view !== to.view) network.setPreferences({ lastView: to.view });
      now.current = { ...now.current, ...to };
      setStored((views) => ({ ...views, ...to }));
    },
    [network],
  );

  const currentStop = useCallback((): NavStop => {
    const { view, dashboard, phone } = now.current;
    if (view === 'dashboard') return { place: dashboard };
    return (
      ((!phone || phone === 'document') && editor.current.currentDoc()) || { place: editorPlace() }
    );
  }, [editor, editorPlace]);

  const applying = useRef(false);
  const activate = useCallback(
    (id: string) => {
      applying.current = true;
      try {
        editor.current.openSession(id);
      } finally {
        applying.current = false;
      }
    },
    [editor],
  );

  const restore = useRef((_key: string) => {});
  const deps = useRef<NavHistoryDeps<NavStop>>({
    // Leaving a terminal for a document is not recorded: the terminal has no stop of its own there.
    currentEntry: () =>
      now.current.view === 'dashboard' || now.current.phone
        ? currentStop()
        : editor.current.currentDoc(),
    isLive: (stop) => {
      if (!isPlace(stop)) return editor.current.isLive(stop);
      if (stop.place.view === 'dashboard') return now.current.signedIn;
      return stop.place.session === null || editor.current.hasSession(stop.place.session);
    },
    isOnScreen: (stop) => {
      if (isPlace(stop)) {
        const { view, dashboard } = now.current;
        const place: ViewPlace = view === 'dashboard' ? dashboard : editorPlace();
        return placeKey(stop.place) === placeKey(place);
      }
      return (
        now.current.view === 'editor' &&
        (!now.current.phone || now.current.phone === 'document') &&
        editor.current.isOnScreen(stop)
      );
    },
    apply: async (stop) => {
      if (isPlace(stop)) {
        const { place } = stop;
        if (now.current.phone || (place.view === 'editor' && place.phone))
          restore.current(placeKey(place));
        if (place.view === 'dashboard') change({ view: 'dashboard', dashboard: place });
        else {
          const sameSession =
            now.current.view === 'editor' && now.current.session === place.session;
          change({ view: 'editor', phone: place.phone });
          if (place.session !== null && (!sameSession || !place.phone)) {
            if (place.phone) now.current.session = place.session;
            activate(place.session);
          }
        }
        return 'applied';
      }
      const result = await editor.current.apply(stop);
      if (result === 'applied')
        change({ view: 'editor', ...(now.current.phone && { phone: 'document' }) });
      return result;
    },
  });
  const {
    state,
    recordNav: record,
    recordJump,
    replaceStop,
    goBack,
    goForward,
    forget,
  } = useNavHistory(deps, NAV_OPS);

  const resume = useRef((_stop: NavStop) => {});
  const historyAccount = useCallback(() => network.directory()?.me ?? null, [network]);
  const onPop = useCallback((stop?: NavStop) => {
    steps.current += 1;
    if (stop) resume.current(stop);
  }, []);
  const signedInNow = status === 'online' || status === 'offline';
  const {
    record: recordBrowser,
    replace: replaceBrowser,
    restoreTo,
    step,
    hasBack,
    beforeEditor,
  } = useCompactEditorNavigation({
    compact,
    browser,
    editor: view === 'editor',
    ready: signedInNow && network.directory() !== null,
    goBack,
    goForward,
    onPop,
    account: historyAccount,
  });
  const openEditor = useCallback(
    (open: () => void) => {
      const step = ++steps.current;
      beforeEditor(() => {
        if (step === steps.current) open();
      });
    },
    [beforeEditor],
  );
  restore.current = (key) => {
    restoreTo.current = key;
  };
  const back = useCallback(() => step(-1), [step]);
  const forward = useCallback(() => step(1), [step]);

  const move = useCallback(
    (asked: DashboardPlace | EditorPlace, replace = false) => {
      const to =
        asked.view === 'editor' && asked.phone === 'agents' && now.current.signedIn ? HOME : asked;
      if (to.view === 'dashboard' && !now.current.signedIn) return false;
      const from = currentStop();
      if (!NAV_OPS.sameTarget(from, { place: to })) {
        if (replace) {
          replaceBrowser({ place: to });
          replaceStop({ place: to });
        } else {
          if (now.current.phone)
            recordBrowser(from, isPlace(from) ? placeKey(from.place) : undefined, { place: to });
          recordJump(from, { place: to });
        }
      }
      change(
        to.view === 'dashboard'
          ? { view: to.view, dashboard: to }
          : { view: to.view, phone: to.phone },
      );
      if (to.view === 'editor' && to.phone && to.session !== null) now.current.session = to.session;
      return true;
    },
    [change, currentStop, recordBrowser, recordJump, replaceBrowser, replaceStop],
  );
  const reach = useCallback(
    (session: string, open: () => void) => {
      if (editor.current.hasSession(session)) {
        open();
        return;
      }
      const step = ++steps.current;
      const stay = (event: KeyboardEvent) => {
        if (writes(event) && step === steps.current) steps.current += 1;
      };
      window.addEventListener('keydown', stay, true);
      void editor.current
        .attachSession(session)
        .then((attached) => {
          if (attached && step === steps.current) open();
        })
        .finally(() => window.removeEventListener('keydown', stay, true));
    },
    [editor],
  );
  // A reload loses the in-memory queue; the browser entry still knows its place.
  resume.current = (stop) => {
    if (needsAccount(stop) && !now.current.signedIn) return;
    const id = isPlace(stop)
      ? stop.place.view === 'editor'
        ? stop.place.session
        : null
      : stop.sessionId;
    const apply = () => {
      void deps.current.apply(stop);
    };
    if (id === null) apply();
    else reach(id, apply);
  };
  const go = useCallback(
    (to: Place) => {
      if (to.view === 'settings') {
        editor.current.openSettings(to.section, to.machine);
        return;
      }
      if (to.view === 'dashboard') {
        if (to.section === 'machines' && to.machine) personAsks(to.machine);
        move(to);
        return;
      }
      openEditor(() => {
        if (to.phone === 'agents') {
          move({ view: 'editor', session: null, phone: 'agents' });
          return;
        }
        const target = to.session ?? now.current.session;
        if (target === null) {
          move({ view: 'editor', session: null });
          return;
        }
        reach(target, () => {
          const { view, session, phone } = now.current;
          const changingTab =
            !!to.phone && view === 'editor' && target === session && phone !== 'agents';
          move(
            { view: 'editor', session: target, ...(phone && { phone: to.phone ?? 'terminal' }) },
            changingTab,
          );
          if (!changingTab) activate(target);
        });
      });
    },
    [activate, openEditor, editor, move, reach],
  );
  // The next person to sign in here must not step back into this one's places.
  const wasSignedIn = useRef(signedIn);
  useLayoutEffect(() => {
    if (wasSignedIn.current === signedIn) return;
    wasSignedIn.current = signedIn;
    if (signedIn) network.setPreferences({ lastView: now.current.view });
    else forget(needsAccount);
  }, [signedIn, network, forget]);

  // Signing in again leaves the page. The way back is a start, not a step in the history.
  useLayoutEffect(() => {
    const place = signedInNow ? takeReturnPlace() : null;
    if (!place) return;
    if (place.view === 'settings') {
      editor.current.openSettings(place.section, place.machine);
      return;
    }
    if (place.view === 'dashboard') {
      change({ view: 'dashboard', dashboard: place });
      return;
    }
    change({ view: 'editor' });
    const { session } = place;
    if (session !== null) reach(session, () => editor.current.openSession(session));
  }, [signedInNow, change, reach, editor]);
  const show = useCallback(
    (to: View) => {
      if (to === now.current.view) {
        // It only stood in until the last view is known; now it is the person's choice.
        if (undecided.current && now.current.signedIn) {
          network.setPreferences({ lastView: to });
          change({ view: to });
        }
        return;
      }
      if (to === 'dashboard') move(now.current.dashboard);
      else openEditor(() => move(editorPlace()));
    },
    [move, change, network, editorPlace, openEditor],
  );
  const showSession = useCallback(
    (id: string) => {
      if (applying.current) return;
      steps.current += 1;
      const { view, phone } = now.current;
      if (view === 'dashboard' || phone) {
        openEditor(() =>
          move({ view: 'editor', session: id, ...(phone && { phone: 'terminal' }) }),
        );
      }
    },
    [openEditor, move],
  );
  const replaceDocument = useCallback(
    (from: NavStop, to: NavEntry) => {
      if (!now.current.phone) return false;
      if (NAV_OPS.sameTarget(from, to)) {
        replaceBrowser(to);
        replaceStop(to);
        return true;
      }
      recordBrowser(from, isPlace(from) ? placeKey(from.place) : undefined, to);
      return false;
    },
    [recordBrowser, replaceBrowser, replaceStop],
  );
  const recordNav = useCallback(
    (to: NavEntry) => {
      if (!replaceDocument(currentStop(), to)) record(to);
      change({ view: 'editor', ...(now.current.phone && { phone: 'document' }) });
    },
    [record, change, currentStop, replaceDocument],
  );
  const recordDocumentJump = useCallback(
    (from: NavEntry, to: NavEntry) => {
      if (!replaceDocument(from, to)) recordJump(from, to);
    },
    [recordJump, replaceDocument],
  );
  const editorShown = useCallback(() => now.current.view === 'editor', []);

  const navigation = useMemo<Navigation>(
    () => ({
      place: view === 'dashboard' ? dashboard : editorStop(session, phone),
      go,
      back,
      forward,
    }),
    [view, dashboard, session, phone, go, back, forward],
  );
  return {
    navigation,
    view,
    dashboard,
    signedIn,
    settled: views.view !== null || status !== 'loading',
    canBack: hasBack || canNavigate(state, deps.current, NAV_OPS, -1),
    canForward: canNavigate(state, deps.current, NAV_OPS, 1),
    show,
    editorShown,
    showSession,
    recordNav,
    recordJump: recordDocumentJump,
  };
}
