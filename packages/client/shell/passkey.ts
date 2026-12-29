import { type CloudCaller, createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import { id, type NetworkErrorCode } from '@conduit/protocol/network/result';
import * as z from '@conduit/protocol/zod-mini';
import type { Place } from './seams';

/**
 * `cancelled`: the person stopped, or let it time out. Browsers don't say which.
 * `unsupported`: not in this client; Desktop opens the page in the browser instead.
 * `sign_in_again`: the Cloud wants a sign-in from the last five minutes. Call `signInAgain` when the person agrees.
 */
export type PasskeyError = NetworkErrorCode | 'cancelled' | 'unsupported' | 'sign_in_again';
export type PasskeyResult<T> = { ok: true; value: T } | { ok: false; error: PasskeyError };
type Json = Record<string, unknown>;

/** Desktop's pages are files, and a passkey belongs to a web address. */
export function canUsePasskeys(): boolean {
  return (
    isSecureContext &&
    location.protocol !== 'file:' &&
    typeof PublicKeyCredential !== 'undefined' &&
    'parseRequestOptionsFromJSON' in PublicKeyCredential
  );
}

/**
 * Not the network store's caller: that one sends a device's token, and only the cookie tells the Cloud when
 * the person last signed in. Passkeys work only on the Cloud's own pages, so the cookie is always there.
 */
const cookieCloud = (): CloudCaller =>
  createCloudCaller({ origin: location.origin, token: async () => null });

const reasons: Record<string, PasskeyError> = {
  NotAllowedError: 'cancelled',
  AbortError: 'cancelled',
  InvalidStateError: 'conflict',
  NotSupportedError: 'unsupported',
};
async function ask(prompt: () => Promise<Credential | null>): Promise<PasskeyResult<Json>> {
  if (!canUsePasskeys()) return { ok: false, error: 'unsupported' };
  try {
    const credential = await prompt();
    if (!credential) return { ok: false, error: 'cancelled' };
    return { ok: true, value: { ...(credential as PublicKeyCredential).toJSON() } };
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    return { ok: false, error: reasons[name] ?? 'invalid' };
  }
}
const needsSignIn = (error: NetworkErrorCode): PasskeyError =>
  error === 'no_access' ? 'sign_in_again' : error;

/** Confirms one action. `options` come from the Cloud and cover exactly that action; send it the answer. */
export function assert(options: Json): Promise<PasskeyResult<Json>> {
  return ask(() =>
    navigator.credentials.get({
      // The browser checks the options itself.
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(
        options as unknown as PublicKeyCredentialRequestOptionsJSON,
      ),
    }),
  );
}

function deviceName(): string {
  const names = ['iPhone', 'iPad', 'Android', 'Mac', 'Windows', 'Linux'];
  return names.find((name) => navigator.userAgent.includes(name)) ?? 'Passkey';
}
export async function enroll(): Promise<PasskeyResult<void>> {
  if (!canUsePasskeys()) return { ok: false, error: 'unsupported' };
  const cloud = cookieCloud();
  const options = await cloud.call('POST passkeys/options');
  if (!options.ok) return { ok: false, error: needsSignIn(options.error) };
  const made = await ask(() =>
    navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(
        options.value as unknown as PublicKeyCredentialCreationOptionsJSON,
      ),
    }),
  );
  if (!made.ok) return made;
  const saved = await cloud.call('POST passkeys', {
    body: { name: deviceName(), attestation: made.value },
  });
  return saved.ok ? { ok: true, value: undefined } : { ok: false, error: saved.error };
}
export async function remove(passkey: string): Promise<PasskeyResult<void>> {
  const removed = await cookieCloud().call('DELETE passkeys/:id', { params: { id: passkey } });
  return removed.ok
    ? { ok: true, value: undefined }
    : { ok: false, error: needsSignIn(removed.error) };
}

const RETURN_PLACE = 'conduit.return-place';
const returnPlace = z.union([
  z.strictObject({ view: z.literal('editor'), session: z.nullable(z.string()) }),
  z.strictObject({
    view: z.literal('dashboard'),
    section: z.literal('agents'),
    space: z.optional(id),
  }),
  z.strictObject({
    view: z.literal('dashboard'),
    section: z.literal('machines'),
    machine: z.optional(id),
  }),
  z.strictObject({
    view: z.literal('dashboard'),
    section: z.literal('people'),
    page: z.optional(z.union([z.enum(['roles', 'activity']), z.strictObject({ person: id })])),
  }),
  z.strictObject({
    view: z.literal('dashboard'),
    section: z.literal('library'),
    page: z.optional(z.enum(['changes', 'history', 'machines', 'friction'])),
  }),
  z.strictObject({
    view: z.literal('settings'),
    section: z.enum([
      'account',
      'network',
      'general',
      'agents',
      'limits',
      'mcp',
      'appearance',
      'shortcuts',
      'library',
      'about',
    ]),
  }),
]) satisfies z.ZodMiniType<Place>;

/**
 * For a page that is about to go. The browser may ask the person first, and doesn't tell when they
 * stay: then the next thing they do here takes it back, or a later sign-in would open this place.
 */
export function keepReturnPlace(place: Place): void {
  const over = new AbortController();
  const until = { capture: true, signal: over.signal };
  const stayed = (e: Event) => {
    if (!(e instanceof KeyboardEvent && e.repeat)) over.abort();
  };
  addEventListener('pointerdown', stayed, until);
  addEventListener('keydown', stayed, until);
  addEventListener(
    'pagehide',
    () => {
      sessionStorage.setItem(RETURN_PLACE, JSON.stringify(place));
      over.abort();
    },
    until,
  );
}

/**
 * Leaves the page for the person's provider and comes back to this address. The address doesn't hold a place
 * in the app, so the tab remembers `place`. Unsaved text on the page is lost: save it before.
 */
export async function signInAgain(place?: Place): Promise<PasskeyResult<void>> {
  const account = await cookieCloud().call('GET account');
  if (!account.ok) return account;
  const [provider, other] = account.value.providers;
  if (!provider) return { ok: false, error: 'not_found' };
  if (place) keepReturnPlace(place);
  const back = encodeURIComponent(location.pathname);
  // Which of them they can still get into, only they know.
  location.assign(
    other ? `/sign-in?again=1&return=${back}` : `/v2/auth/${provider}/start?return=${back}`,
  );
  return { ok: true, value: undefined };
}
/** Where to open the app after it left the page. Given once. */
export function takeReturnPlace(): Place | null {
  const saved = sessionStorage.getItem(RETURN_PLACE);
  sessionStorage.removeItem(RETURN_PLACE);
  if (!saved) return null;
  try {
    return returnPlace.parse(JSON.parse(saved));
  } catch {
    return null;
  }
}
