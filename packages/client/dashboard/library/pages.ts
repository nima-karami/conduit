const libraryPageTitles = {
  changes: 'Changes',
  history: 'History',
  machines: 'Machines',
  friction: 'Friction',
};
type Page = keyof typeof libraryPageTitles;

const library = { view: 'dashboard', section: 'library' } as const;
export const libraryTabs = [
  { id: 'files', label: 'Files', place: library },
  ...(Object.keys(libraryPageTitles) as Page[]).map((id) => ({
    id,
    label: libraryPageTitles[id],
    place: { ...library, page: id },
  })),
];
