const PLACES = [0, 1];
export const MIXES = PLACES.flatMap((web) =>
  PLACES.flatMap((cloud) => PLACES.map((engine) => ({ web, cloud, engine }))),
).map((mix) => ({ ...mix, label: `web${mix.web}-cloud${mix.cloud}-engine${mix.engine}` }));

/**
 * Checks every mix, also after one has failed: which ones fail tells where the fault is.
 * `check` answers with an exit code, and `done` hears of the results so far after each mix.
 */
export async function checkMixes(mixes, check, done) {
  const results = [];
  for (const mix of mixes) {
    const started = Date.now();
    const status = await check(mix);
    const seconds = Math.round((Date.now() - started) / 1000);
    results.push({ mix: mix.label, passed: status === 0, seconds });
    done(results);
  }
  return results;
}
