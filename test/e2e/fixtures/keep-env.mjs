// On Windows hc lays the registry's variables over a new terminal's environment, so the server it
// runs would get the real profile and PATH back. Preloaded into every node process of a test, and
// acting in the supervisor alone: sessions and tools keep the environment they were given.
if (/[\\/]supervise\.js$/.test(process.argv[1] ?? ''))
  for (const [key, value] of Object.entries(JSON.parse(process.env.CONDUIT_E2E_KEEP_ENV ?? '{}')))
    if (value === null) delete process.env[key];
    else process.env[key] = value;
