const pattern = (...names: string[]) => new RegExp(`^(${names.join('|')})$`, 'i');

/** Where the tools are and how they reach the network. Every server gets these. */
const EVERYONE = pattern(
  'PATH|PATHEXT|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|SYSTEMROOT|WINDIR|APPDATA|LOCALAPPDATA',
  'LANG|LANGUAGE|LC_(ALL|CTYPE|MESSAGES|NUMERIC|TIME|COLLATE|MONETARY)|TMP|TEMP|TMPDIR',
  'GOROOT|GOPATH|GOBIN|GOMODCACHE|GOCACHE|CARGO_HOME|RUSTUP_HOME|JAVA_HOME|VIRTUAL_ENV',
  'ProgramFiles|DOTNET_CLI_HOME|DOTNET_ROOT|XDG_CACHE_HOME',
  'HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY',
);

// An owner tool may run a build that reads variables Conduit has never heard of.
const RUNTIME_PREFIX = /^(CONDUIT_|ELECTRON_|HC_)/i;
const RUNTIME_KEYS = pattern(
  'NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE',
  'CHROME_CRASHPAD_PIPE_NAME|CHROME_DESKTOP',
  'APPIMAGE|APPDIR|ARGV0|OWD',
);

/** Probes and servers get the same, or one would find a tool that the other doesn't. */
export function languageServerEnv(env: NodeJS.ProcessEnv, owner = false) {
  if (owner)
    return Object.fromEntries(
      Object.entries(env).filter(([key]) => !RUNTIME_PREFIX.test(key) && !RUNTIME_KEYS.test(key)),
    );
  const safe = Object.fromEntries(Object.entries(env).filter(([key]) => EVERYONE.test(key)));
  for (const [key, value] of Object.entries(safe)) {
    if (!/_proxy$/i.test(key) || !value?.includes('@')) continue;
    const scheme = value.match(/^[a-z][a-z0-9+.-]*:\/\//i)?.[0] ?? '';
    try {
      const endpoint = new URL(scheme ? value : `http://${value}`);
      if (!endpoint.hostname || (!endpoint.username && !endpoint.password))
        throw Error('Invalid proxy');
      safe[key] = scheme + endpoint.host;
    } catch {
      delete safe[key];
    }
  }
  return safe;
}
