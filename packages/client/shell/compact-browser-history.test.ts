// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { connectCompactBrowserHistory } from './compact-browser-history';

it('shows the Terminal for a stored stop on a surface this version does not have', () => {
  const place = { view: 'editor', session: 's', phone: 'board' };
  history.replaceState(
    { conduitEditor: { token: 't', position: 0, account: null, stop: { place } } },
    '',
  );
  const onPop = vi.fn();
  const browser = connectCompactBrowserHistory(
    () => null,
    onPop,
    () => {},
    () => {},
  );
  browser.resume();
  expect(onPop).toHaveBeenCalledWith({ place: { ...place, phone: 'terminal' } });
  browser.dispose();
});
