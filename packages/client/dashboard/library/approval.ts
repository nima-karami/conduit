import type { LibraryChange } from '@conduit/protocol/network/library';

type Json = Record<string, unknown>;
export type Sign = (options: Json, digest?: string) => Promise<Json>;

type Content = Pick<LibraryChange, 'base' | 'files'>;
/** The same for the same content, whatever order its fields came in. */
export function contentOf({ base, files }: Content) {
  return JSON.stringify({ base, files }, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
}
export async function reviewDigest(change: Content) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contentOf(change)));
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export async function approve(
  shown: LibraryChange,
  auth: {
    request(id: string): Promise<{ digest: string; options: Json }>;
    sign: Sign;
    send(id: string, assertion: Json): Promise<unknown>;
  },
) {
  const { id, digest } = shown;
  if (!shown.files.length || shown.state !== 'pending' || digest !== (await reviewDigest(shown)))
    throw Error('Review the updated change.');
  const challenge = await auth.request(id);
  if (challenge.digest !== digest) throw Error('Review the updated change.');
  // The server binds its challenge to the id, base and digest. Only the signed assertion crosses back.
  const assertion = await auth.sign(challenge.options, digest);
  await auth.send(id, assertion);
}
