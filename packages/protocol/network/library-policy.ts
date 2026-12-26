const secret =
  /^(?:\.env.*|.*\.(?:pem|key|p12|pfx)|id_rsa.*|id_ed25519.*|.*credentials.*|auth\.json|\.npmrc|\.netrc|\.pypirc)$/i;

const credentialStores = new Set(['.aws', '.azure', '.kube', '.mozilla', '.password-store']);
const credentialPaths = [
  ...['conduit', 'conduit (dev)'].flatMap((name) => [
    ['.config', name],
    ['library', 'application support', name],
    ['appdata', 'roaming', name],
    ['appdata', 'local', name],
    ['.local', 'share', name],
  ]),
  ['.config', 'opencode'],
  ['network', 'device', 'device.json'],
  ['.conduit', 'session'],
  ['appdata', 'roaming', 'microsoft', 'protect'],

  ['.docker', 'config.json'],
  ['.config', 'gh'],
  ['.config', 'gcloud'],
  ['library', 'keychains'],
  ...['google-chrome', 'chromium', 'bravesoftware'].map((name) => ['.config', name]),
  ...['google', 'firefox', 'bravesoftware'].map((name) => ['library', 'application support', name]),
  ...['local', 'roaming'].flatMap((dir) => [
    ['appdata', dir, 'google', 'chrome'],
    ['appdata', dir, 'chromium'],
    ['appdata', dir, 'mozilla'],
    ['appdata', dir, 'bravesoftware'],
    ['appdata', dir, 'microsoft', 'edge'],
  ]),
];

export function privatePath(absPath: string) {
  const normalized = absPath.replaceAll('\\', '/').normalize('NFC');
  const windows = /^(?:[A-Za-z]:|\/\/)/.test(normalized) || absPath.startsWith('\\');
  if (windows && normalized.replace(/^(?:\/\/[?.]\/)?[A-Za-z]:\//, '').includes(':')) return true;
  const parts = normalized
    .split('/')
    .filter(Boolean)
    .map((part) =>
      part
        .toUpperCase()
        .toLowerCase()
        .replace(/[. ]+$/u, ''),
    );
  return parts.some(
    (part, i) =>
      secret.test(part) ||
      credentialStores.has(part) ||
      credentialPaths.some((run) => run.every((segment, offset) => parts[i + offset] === segment)),
  );
}

export function sameLibraryPaths(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
  );
}

export const libraryItemLabel = (path: string) =>
  path.split('/').at(path.endsWith('/SKILL.md') ? -2 : -1) ?? path;

export function neverServedReason(
  absPath: string,
  _sourceRoot: string,
): 'never_served' | undefined {
  const parts = absPath.replaceAll('\\', '/').toLowerCase().split('/');
  const checked = parts.map((part, i) => {
    if (part !== '.claude' && part !== '.codex') return part;
    if (
      parts[i + 1] === 'skills' ||
      (i === parts.length - 2 && /^(claude|agents)\.md$/i.test(parts[i + 1]))
    )
      return '';
    return part;
  });
  if (
    checked.some((part) => /^(?:\.git|\.ssh|\.gnupg|\.cursor|\.codex)$|^\.claude/i.test(part)) ||
    parts.includes('node_modules') ||
    privatePath(absPath)
  )
    return 'never_served';
}

const signatures = [
  /-----BEGIN (?:[A-Z0-9 ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[baprs]-|sk-(?:proj-|ant-)?|sk_live_|rk_live_|AIza)[\w-]{16,}/,
  /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/,
  /(?:aws_secret_access_key|secret[_-]?key|api[_-]?key|access[_-]?token|client[_-]?secret|password|private[_-]?key|auth[_-]?token)["']?\s*[:=]\s*["']?(?!(?:required\b|process\.env[.[]|os\.(?:environ|getenv)|\$\{?\w+\}?\s*$))[^\s"',;]{8,}/im,
  /\b[a-z][a-z\d+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /authorization:\s*bearer\s+[\w./+=~-]{8,}/i,
];
export function hasSecret(text: string) {
  return signatures.some((pattern) => pattern.test(text));
}
export function hasSecretBytes(data: Uint8Array) {
  if (hasSecret(new TextDecoder().decode(data))) return true;
  return (
    data.includes(0) &&
    ['utf-16le', 'utf-16be'].some((enc) => hasSecret(new TextDecoder(enc).decode(data)))
  );
}
export function pathComponent(name: string): string {
  if (
    !name ||
    name.endsWith('.') ||
    name.endsWith(' ') ||
    /[\\:<>"|?*\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(name) ||
    /^\.?git~[1-9]$/i.test(name) ||
    /^\.git$/i.test(name) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(name)
  ) {
    throw new Error('Unsafe path component');
  }
  return name.normalize('NFC').toUpperCase().toLowerCase().replaceAll('ß', 'ss');
}

export function safeLibraryPath(path: string) {
  if (
    /\p{Surrogate}/u.test(path) ||
    /%(?:25)*(?:2e|2f|5c|3a|[01][0-9a-f]|7f)/i.test(path) ||
    neverServedReason(path, '')
  )
    return false;
  try {
    path.split('/').forEach(pathComponent);
    return true;
  } catch {
    return false;
  }
}
export function distinctPaths(paths: Iterable<string>) {
  const seen = new Map<string, string>();
  for (const path of paths) {
    let key = '';
    const parts = path.split('/');
    for (const [i, name] of parts.entries()) {
      key += `/${pathComponent(name)}`;
      const value = name + (i + 1 === parts.length ? '' : '/');
      if (seen.has(key) && seen.get(key) !== value) return false;
      seen.set(key, value);
    }
  }
  return true;
}
