// The loading look draws with what jsdom lacks. Nothing moves, as on a page that has none of it.
document.documentElement.dataset.softwareRendering = '';
window.matchMedia ??= ((media: string) => ({
  media,
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
