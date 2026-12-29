import { Book, Monitor, Users } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { LOAD_STR } from '../components/loading-dialog';
import { LogoWaiting } from '../loading/loading';
import { onDemand, useOnDemand } from '../on-demand';
import { onDemandView } from '../on-demand-view';
import { DASHBOARD_STR } from '../shell/dashboard-strings';
import { type Place, type Section, useDirectory } from '../shell/seams';
import { agentsSection } from './agents/section';
import { usePeopleNav } from './people/use-people-nav';

type ViewProps = {
  place: Place;
  render(view: ReturnType<Section['useView']>): ReactNode;
};

export type DashboardSection =
  | Section
  | (Omit<Section, 'useView'> & {
      View: ComponentType<ViewProps>;
    });

function viewOf(useView: Section['useView']) {
  return function LoadedSection({ place, render }: ViewProps) {
    return render(useView(place));
  };
}

const library = onDemand(() =>
  import('./library/section').then(({ librarySection, LibraryChangesCount }) => ({
    librarySection,
    LibraryChangesCount,
  })),
);
const pageWaits = () => <LogoWaiting label={LOAD_STR.loading} />;
const MachinesView = onDemandView(
  async () => viewOf((await import('./machines/section')).machinesSection.useView),
  pageWaits,
);
const PeopleView = onDemandView(
  async () => viewOf((await import('./people/section')).peopleSection.useView),
  pageWaits,
);
const LibraryView = onDemandView(
  async () => viewOf((await library.load()).librarySection.useView),
  pageWaits,
);
function LibraryChangesCount() {
  const loaded = useOnDemand(library, true);
  return loaded ? <loaded.LibraryChangesCount /> : null;
}

/** In the order the side navigation shows them. */
export const SECTIONS: readonly DashboardSection[] = [
  agentsSection,
  {
    id: 'machines',
    icon: <Monitor size={16} />,
    label: DASHBOARD_STR.pages.machines,
    useNav: () => ({ count: useDirectory()?.machines.length }),
    View: MachinesView,
  },
  {
    id: 'people',
    icon: <Users size={16} />,
    label: DASHBOARD_STR.pages.people,
    useNav: usePeopleNav,
    View: PeopleView,
  },
  {
    id: 'library',
    icon: <Book size={17} />,
    label: 'Library',
    useNav: () => ({ badge: <LibraryChangesCount /> }),
    View: LibraryView,
  },
];

export function prefetchDashboard(): () => void {
  let idle = 0;
  const paint = requestAnimationFrame(() => {
    idle = requestAnimationFrame(() => {
      void Promise.allSettled([
        MachinesView.preload(),
        PeopleView.preload(),
        LibraryView.preload(),
      ]);
    });
  });
  return () => {
    cancelAnimationFrame(paint);
    cancelAnimationFrame(idle);
  };
}
