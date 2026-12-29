export const DASHBOARD_STR = {
  /** Here, so the first load doesn't bring all the text of those pages. */
  pages: { machines: 'Machines', people: 'People' },
  navigation: 'Dashboard',
  sections: 'Sections',
  back: 'Back',
  search: 'Search',
  searchIn: (title: string) => `Search ${title}`,
  filter: 'Filter',
  on: 'on',
  clear: 'Clear',
  view: 'View',
  sort: 'Sort',
  group: 'Group',
  sortAndGroup: 'Sort and group',
  share: 'Share',
  more: 'More',
  waiting: (n: number) => `${n.toLocaleString()} waiting`,
};
