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

// The render jobs' browser and commands are in verify.yml.
const RENDER_WORKFLOW = '.github/workflows/verify.yml';
/** Files no story, build step or render reads. A story that did would list the file, and that wins. */
const IRRELEVANT = [
  /^(?:\.claude|\.github|\.husky|\.vscode|build|design|docs|electron|native|resources|scripts|server|test|tools|types)\//,
  /^storybook\/coverage\//,
  /^assets\/(?:mac|tray)\/|^assets\/[^/]+\.ico$/,
  /^[^/]+\.md$/,
  /^(?:LICENSE|THIRD_PARTY_NOTICES\.txt|audit-exceptions\.json|biome\.json|esbuild\.(?:mjs|d\.mts)|nimbus\.project\.json|vitest\.config\.ts)$/,
  /^\.(?:fallowrc\.json|gitattributes|gitignore|gitleaks\.toml|lintstagedrc\.json)$/,
];
/** Code the bundlers would have listed if a story reached it. */
const BUNDLED = /^(?:src|webview|storybook\/[^/]+)\/.+\.(?:[cm]?[jt]sx?|css)$/;

/** Why every story has to be rendered, or null when the affected ones are enough. */
export function everyStoryReason({ stories, preview, build, changed }) {
  const shared = new Set([...preview, ...build, RENDER_WORKFLOW]);
  const mapped = new Set(Object.entries(stories).flat(2));
  for (const file of changed) {
    if (shared.has(file)) return `${file} reaches every story`;
    if (mapped.has(file) || BUNDLED.test(file)) continue;
    if (!IRRELEVANT.some((pattern) => pattern.test(file)))
      return `${file} can't be traced to the stories it reaches`;
  }
  return null;
}

export function storiesToVisit({ stories, preview, build, changed, all }) {
  const files = new Set(changed);
  const visitAll = all || everyStoryReason({ stories, preview, build, changed }) !== null;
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

/**
 * The media a story renders under, from its own parameters:
 *   `motion: 'allowed'`      browser and app motion on (only the Flow background story)
 *   `forcedColors: 'active'` the OS forced-colours mode, for checks that need it
 * Anything else renders with reduced motion and without forced colours.
 */
export function storyMedia({ motion, forcedColors } = {}) {
  const { media, global } = motionSettings(motion);
  return {
    media: { reducedMotion: media, forcedColors: forcedColors === 'active' ? 'active' : 'none' },
    global,
  };
}
