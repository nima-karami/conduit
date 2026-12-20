function errorMessage(text) {
  const [summary, ...stack] = text.split('\n');
  if (stack[0]?.trimStart().startsWith('at ')) {
    return summary.replace(/^[A-Za-z]*Error: /, '');
  }
  return text;
}

export function visitProblemDetail(visit, interruption) {
  const errors = new Set([...visit.consoleErrors.map(errorMessage), ...visit.pageErrors]);
  for (const { kind, name } of visit.faults) {
    errors.delete(`[story host] unhandled ${kind}: ${name}`);
  }
  const problems = [];
  for (const expected of new Set(visit.expectedErrors)) {
    if (!errors.delete(expected)) problems.push(`expected error did not occur: ${expected}`);
  }
  problems.push(...errors);
  if (visit.storyError) problems.push(visit.storyError);
  if (interruption) problems.push(interruption);
  else if (!visit.storyError && !visit.ready) problems.push('story never became ready');
  problems.push(...visit.faults.map(({ kind, name }) => `unhandled host ${kind}: ${name}`));
  problems.push(...visit.foreignRequests.map((url) => `blocked foreign request: ${url}`));
  return [...new Set(problems)].join('; ').replace(/\s*\r?\n\s*/g, ' ');
}

export function judgeVisit(visit) {
  const detail = visitProblemDetail(visit);
  return detail ? [`${visit.id} [${visit.theme}] ${detail}`] : [];
}

const buildInputs =
  /^(?:package(?:-lock)?\.json|assets\/icon[^/]*\.png|storybook\/(?:main\.ts|run\.mjs|\.npmrc|package(?:-lock)?\.json|plugins\/.+|checks\/(?:components|control-font|ink-clip|render(?:-judge|-plan|-pool)?)\.mjs)|webview\/ts\.worker\.ts)$/;

export function storiesToVisit({ stories, preview, changed, all }) {
  const files = new Set(changed);
  const visitAll =
    all ||
    changed.some((file) => buildInputs.test(file)) ||
    preview.some((file) => files.has(file));
  return Object.keys(stories)
    .filter((file) => visitAll || files.has(file) || stories[file].some((dep) => files.has(dep)))
    .sort();
}

export function indexedStoryIds(entries, modulePaths, selectedPaths, all) {
  const modules = new Set(modulePaths);
  const indexed = new Map();
  for (const entry of Object.values(entries)) {
    if (entry.type !== 'story') continue;
    const file = `storybook/${entry.importPath.replace(/^\.\//, '')}`;
    if (!modules.has(file)) throw new Error(`Indexed story has no module entry: ${file}`);
    indexed.set(file, [...(indexed.get(file) ?? []), entry.id]);
  }
  if (all && !indexed.size) throw new Error('No stories in Storybook index');
  return [...new Set(selectedPaths)]
    .flatMap((file) => {
      const ids = indexed.get(file);
      if (!ids) throw new Error(`Selected story file has no index entry: ${file}`);
      return ids;
    })
    .sort();
}

export function unseenPrivateComponents(components, visits) {
  const seen = new Set();
  for (const ids of visits) {
    for (const id of ids) seen.add(id);
  }
  return components.filter(({ id, exported }) => !exported && !seen.has(id)).map(({ id }) => id);
}

export function motionSettings(motion) {
  return motion === 'allowed'
    ? { media: 'no-preference', global: 'off' }
    : { media: 'reduce', global: 'on' };
}
