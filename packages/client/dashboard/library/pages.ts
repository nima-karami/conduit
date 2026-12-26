export const libraryPageTitles = {
  changes: 'Changes',
  history: 'History',
  machines: 'Machines',
  friction: 'Friction',
};
type Page = keyof typeof libraryPageTitles;

export const libraryPages = (Object.keys(libraryPageTitles) as Page[]).map((id) => ({
  id,
  label: libraryPageTitles[id],
}));
