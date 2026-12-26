const ENCODED = /%(?:25)*(?:2e|2f|5c|3a|[01][0-9a-f]|7f)/i;
const UNSAFE = /[\\:\p{Cc}]/u;

export function validRelative(rel: string): boolean {
  return (
    !UNSAFE.test(rel) &&
    !ENCODED.test(rel) &&
    rel.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

export function parseLibraryPath(value: string): [string, string?, string?] | null {
  if (!validRelative(value)) return null;
  const [collection, source, ...parts] = value.split('/');
  return [collection, source, parts.length ? parts.join('/') : undefined];
}

export function formatLibraryPath(collection: string, source?: string, rel?: string): string {
  return [collection, source, rel?.replaceAll('\\', '/')].filter(Boolean).join('/');
}
