/**
 * Import this in any test that runs real git. An inherited GIT_AUTHOR_* outranks the scratch repo's
 * own identity, and the GIT_DIR a git hook exports points every command at the repo being committed
 * to. It cleans process.env, not one spawn's env, because the code under test starts git from there.
 */
for (const name of Object.keys(process.env)) {
  if (name.toUpperCase().startsWith('GIT_')) delete process.env[name];
}
