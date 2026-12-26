import type { Resource } from '@conduit/protocol/network/access';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory, Preferences } from '@conduit/protocol/network/directory';
import type { PersonMailRequest } from '@conduit/protocol/network/person-mail-request';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type { PendingLibraryChange } from '@conduit/workspace/network/pending-library-changes';
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from 'react';
import type { MenuEntry } from '../components/context-menu';
import type { SettingsTab } from '../settings/settings-page';

export type PhoneTab = 'terminal' | 'files' | 'changes' | 'messages';
export type PhoneSurface = 'agents' | 'document' | PhoneTab;

export type Place =
  /** Null: nothing is picked. The id carries its machine (`@conduit/workspace/contracts/machine-id`). */
  | { view: 'editor'; session: string | null; phone?: PhoneSurface }
  | { view: 'dashboard'; section: 'agents'; space?: string }
  | { view: 'dashboard'; section: 'machines'; machine?: string }
  | { view: 'dashboard'; section: 'people'; page?: 'roles' | 'activity' | { person: string } }
  | {
      view: 'dashboard';
      section: 'library';
      page?: 'changes' | 'history' | 'machines' | 'friction';
      review?: { network: string; id: string };
    }
  /** Over either view, which stays as it was. */
  | { view: 'settings'; section: SettingsTab; machine?: string };
/** Where a person can be. */
export type ViewPlace = Exclude<Place, { view: 'settings' }>;
export type SectionId = Extract<Place, { view: 'dashboard' }>['section'];

/** One history for both views. */
export interface Navigation {
  readonly place: ViewPlace;
  go(to: Place): void;
  back(): void;
  forward(): void;
}

export interface Choice {
  readonly value: string;
  readonly options: readonly { value: string; label: string }[];
  pick(value: string): void;
}
/** Several groups, several picked in each. The icon shows a dot while anything is picked. */
export interface Filter {
  readonly groups: readonly {
    readonly id: string;
    readonly label: string;
    readonly options: readonly { value: string; label: string }[];
    readonly picked: readonly string[];
  }[];
  change(group: string, picked: readonly string[]): void;
  clear(): void;
}
/** A section's sub-page. Each has its own address, so choosing one is going there. */
export interface SectionTab {
  readonly id: string;
  readonly label: string;
  readonly place: ViewPlace;
  readonly count?: number;
}
/** Search, filter and sort are quiet icons in one place. A section says which it has and never draws them. */
export interface SectionHeader {
  readonly title: string;
  /** A way up shown beside the title. */
  back?(): void;
  /** Left off a page one level down, such as one person or one review. */
  readonly tabs?: { readonly selected: string; readonly items: readonly SectionTab[] };
  readonly search?: { readonly text: string; change(text: string): void };
  readonly filter?: Filter;
  readonly sort?: Choice;
  readonly group?: Choice;
  /**
   * The content is a table, whose column names sort it. Grouping is then an icon of its own, and
   * "…" holds the columns and search besides `menu`.
   */
  readonly table?: {
    readonly group: Choice;
    readonly columns: {
      readonly heading: string;
      readonly options: readonly { value: string; label: string; shown: boolean }[];
      toggle(value: string): void;
    };
    /** Heads what follows the columns in "…". */
    readonly more: string;
  };
  readonly add?: { readonly label: string } & (
    | { run(): void }
    | { readonly menu: readonly MenuEntry[] }
  );
  /** With an icon the label is its tooltip and accessible name; without one it is a text button. */
  readonly actions?: readonly { readonly label: string; readonly icon?: ReactNode; run(): void }[];
  readonly people?: readonly string[];
  share?(): void;
  readonly menu?: readonly MenuEntry[];
}
export interface SectionNav {
  readonly count?: number;
  /** In place of `count`, for one that loads by itself. */
  readonly badge?: ReactNode;
}
export interface SectionView {
  header: SectionHeader;
  content: ReactNode;
  /**
   * The head is a panel of its own, and so is each column or card of the content (`dash__panel`).
   * Without it the page is one panel.
   */
  split?: boolean;
}
export interface Section {
  readonly id: SectionId;
  readonly icon: ReactNode;
  readonly label: string;
  /** Hooks: the frame calls each from a component of its own, so a section can hold state in them. */
  useNav(): SectionNav;
  useView(place: Place): SectionView;
}

/** A page outside the frame: sign-in, connect a machine, an invite. `path` is the client's own. */
export interface FullPage {
  readonly path: string;
  readonly Page: ComponentType;
}

export interface NetworkStore {
  /** The last one received; it stays while offline. The same object until something changes. */
  directory(): Directory | null;
  status(): 'signed-out' | 'loading' | 'online' | 'offline';
  /** Null until signed in. The same object until something changes. */
  preferences(): Preferences | null;
  setPreferences(change: Partial<Preferences>): void;
  /** The signed-in person's pending Library reviews, loaded after the connection is online. */
  libraryApprovals?(): readonly PendingLibraryChange[];
  /** The directory's id for the computer this client runs on. Null in a browser and before it has joined. */
  readonly thisMachine: string | null;
  subscribe(listener: () => void): () => void;
  /** The person asked. It also tries again by itself. */
  retry(): void;
  readonly cloud: CloudCaller;
  personMail?(request: PersonMailRequest): Promise<NetworkResult<unknown>>;
  /** The Cloud's web address, for commands and links a person copies. Null when this build has none. */
  readonly origin: string | null;
}

/** Dialogs a section can open. The app owns their state. */
export interface Dialogs {
  /** `space` is the Cloud's id. */
  newAgent(at?: { machine?: string; space?: string }): void;
  share(on: Resource): void;
  /**
   * Asks about the unsaved text in files of this agent, and calls `end` unless the person cancels. `end` says whether
   * the agent was stopped. False: it has no unsaved text, and nothing was asked.
   */
  endWithUnsavedText(session: string, end: () => Promise<boolean>): boolean;
  /**
   * Moves the person's own agent through its machine, which knows the people and the rules there, and asks about both.
   * Null takes it out of its space. False when that machine can't be asked now.
   */
  moveAgent(
    agent: { machine: string; session: string; title: string },
    to: { id: string; name: string } | null,
  ): boolean;
}

export const DialogsContext = createContext<Dialogs | null>(null);
export const NavigationContext = createContext<Navigation | null>(null);
export const NetworkStoreContext = createContext<NetworkStore | null>(null);

function required<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`${what} is used outside its provider`);
  return value;
}
export function useNavigation(): Navigation {
  return required(useContext(NavigationContext), 'Navigation');
}
export function useDialogs(): Dialogs {
  return required(useContext(DialogsContext), 'Dialogs');
}
export function useNetworkStore(): NetworkStore {
  return required(useContext(NetworkStoreContext), 'NetworkStore');
}
export function useDirectory(): Directory | null {
  const store = useNetworkStore();
  return useSyncExternalStore(store.subscribe, store.directory);
}
