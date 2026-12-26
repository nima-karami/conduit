import { Book, Monitor, Users } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { onDemand, useOnDemand } from '../on-demand';
import { onDemandView } from '../on-demand-view';
import { type Place, type Section, useDirectory } from '../shell/seams';
import { agentsSection } from './agents/section';
import { libraryPages } from './library/pages';
import { MACHINES_STR } from './machines/machines-strings';
import { PEOPLE_STR } from './people/people-strings';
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
const MachinesView = onDemandView(async () =>
  viewOf((await import('./machines/section')).machinesSection.useView),
);
const PeopleView = onDemandView(async () =>
  viewOf((await import('./people/section')).peopleSection.useView),
);
const LibraryView = onDemandView(async () => viewOf((await library.load()).librarySection.useView));
function LibraryChangesCount() {
  const loaded = useOnDemand(library, false);
  return loaded ? <loaded.LibraryChangesCount /> : null;
}

/** In the order the side navigation shows them. */
export const SECTIONS: readonly DashboardSection[] = [
  agentsSection,
  {
    id: 'machines',
    icon: <Monitor size={16} />,
    label: MACHINES_STR.title,
    useNav: () => ({ count: useDirectory()?.machines.length, children: [] }),
    View: MachinesView,
  },
  {
    id: 'people',
    icon: <Users size={16} />,
    label: PEOPLE_STR.title,
    useNav: usePeopleNav,
    View: PeopleView,
  },
  {
    id: 'library',
    icon: <Book size={17} />,
    label: 'Library',
    useNav: () => ({
      children: libraryPages.map(({ id, label }) => ({
        id,
        label,
        place: { view: 'dashboard', section: 'library', page: id },
        badge: id === 'changes' ? <LibraryChangesCount /> : undefined,
      })),
    }),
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
