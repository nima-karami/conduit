// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { beforeEach, expect, it, vi } from 'vitest';
import { PEOPLE } from '../dashboard/network.fake';
import { createPeopleCloud, peopleDirectory } from '../dashboard/people/people.fake';
import { peopleHarness } from '../sharing/testing';
import { canUsePasskeys, enroll, signInAgain } from '../shell/passkey';
import { PasskeyOffer } from './passkey-offer';

vi.mock('../shell/passkey', () => ({
  canUsePasskeys: vi.fn(),
  enroll: vi.fn(),
  signInAgain: vi.fn(),
}));
const page = peopleHarness();
const withPasskeys = (count: number) =>
  createPeopleCloud({
    'GET account': { passkeys: Array.from({ length: count }, (_, n) => ({ id: `${n}` })) },
  });
beforeEach(() => {
  localStorage.clear();
  vi.mocked(canUsePasskeys).mockReturnValue(true);
});

it('offers a passkey to someone without one, and goes once it is added', async () => {
  vi.mocked(enroll).mockResolvedValue({ ok: true, value: undefined });
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(0) });
  await page.press('Add a passkey');
  expect(enroll).toHaveBeenCalledTimes(1);
  expect(page.text()).toBe('');
});

it('isn’t shown where there is one already, or where none can be made', async () => {
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(1) });
  expect(page.text()).toBe('');
  vi.mocked(canUsePasskeys).mockReturnValue(false);
  await page.show(<PasskeyOffer key="desktop" />, { cloud: withPasskeys(0) });
  expect(page.text()).toBe('');
});

it('stays away once dismissed', async () => {
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(0) });
  await page.press('Dismiss');
  expect(page.text()).toBe('');
  await page.show(<PasskeyOffer key="next" />, { cloud: withPasskeys(0) });
  expect(page.text()).toBe('');
});

it('stays after a cancel, says what failed, and asks for a new sign-in when it is too old', async () => {
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(0) });
  vi.mocked(enroll).mockResolvedValue({ ok: false, error: 'cancelled' });
  await page.press('Add a passkey');
  expect(page.alert()).toBe('');
  vi.mocked(enroll).mockResolvedValue({ ok: false, error: 'cloud_unreachable' });
  await page.press('Add a passkey');
  expect(page.alert()).not.toBe('');
  vi.mocked(enroll).mockResolvedValue({ ok: false, error: 'sign_in_again' });
  vi.mocked(signInAgain).mockResolvedValue({ ok: true, value: undefined });
  await page.press('Add a passkey');
  await page.press('Sign in');
  expect(signInAgain).toHaveBeenCalledWith({ view: 'dashboard', section: 'agents' });
});

it('one person’s dismissal doesn’t hide it from the next', async () => {
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(0) });
  await page.press('Dismiss');
  await page.show(<PasskeyOffer key="next" />, {
    cloud: withPasskeys(0),
    directory: { ...peopleDirectory, me: PEOPLE.sam },
  });
  expect(page.get('Add a passkey')).toBeDefined();
});

it('says when this device has one already', async () => {
  vi.mocked(enroll).mockResolvedValue({ ok: false, error: 'conflict' });
  await page.show(<PasskeyOffer />, { cloud: withPasskeys(0) });
  await page.press('Add a passkey');
  expect(page.alert()).toBe('This device already has a passkey for your account.');
});
