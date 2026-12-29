import { readFileSync } from 'node:fs';
import { basename, dirname, posix } from 'node:path';
import { hasPlatformOwner } from './ci-jobs.mjs';
import { imports, resolveImport } from './workspace-boundaries.mjs';

const SUITE = /^(?:apps|packages|tools|test)\/.*\.test\.tsx?$/;
const STORY = /^tools\/storybook\/stories\/.*\.stories\.tsx$/;
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SOURCE = /^(?:apps|packages|tools|test)\//;
const MANIFEST = /^(?:(?:apps|packages|tools)\/[^/]+\/)?package\.json$/;
const GLOBAL =
  /^(?:\.github\/|tools\/(?:build\/|verification\/(?:ci-jobs|test-|verify|workspace-boundaries))|test\/e2e\/ci\/|(?:.*\/)?(?:package-lock\.json|npm-shrinkwrap\.json|tsconfig[^/]*\.json|vitest\.config\.[^/]+|biome\.json|\.npmrc|\.tool-versions)$)/;
const DOC = /^(?:(?:README|CHANGELOG|CLAUDE|AGENTS)\.md$|docs\/(?!design\/reference\/).*\.md$)/;
const FIXTURE = /^(?:test\/(?:e2e\/)?fixtures\/|tools\/storybook\/fixtures\/)/;
const STORYBOOK_ENTRIES = [
  'tools/storybook/main.ts',
  'tools/storybook/manager.ts',
  'tools/storybook/preview.tsx',
];

// These paths cross a process, wire, or fixture boundary without importing the implementation.
const BOUNDARIES = [
  {
    name: 'Electron IPC',
    inputs:
      /^(?:apps\/desktop\/preload\/|apps\/desktop\/main\/(?:main\.ts$|ipc[^/]*\.[^/]+$)|packages\/client\/bridge\.ts$)/,
    consumers:
      /^(?:apps\/desktop\/(?:main|preload)\/|packages\/client\/|test\/integration\/desktop\/)/,
  },
  {
    name: 'Engine process and pinned runtime',
    inputs:
      /^(?:packages\/runtime\/runtime-pins\.json$|apps\/engine\/(?:main\.ts$|(?:server-main|server-compose|server-entry)[^/]*\.[^/]+$))/,
    consumers: /^(?:test\/integration\/(?:engine|desktop|packages)\/|apps\/engine\/)/,
  },
  {
    name: 'Engine session process',
    inputs: /^apps\/engine\/sessions\//,
    consumers:
      /^test\/integration\/(?:engine\/(?:server-runtime|server-domain|server-recovery)|desktop\/(?:server-|terminal-|hc-))/,
  },
  {
    name: 'Native tray protocol and helper',
    inputs:
      /^(?:apps\/desktop\/tray\/|apps\/engine\/tray(?:\/|-channel)|packages\/workspace\/contracts\/tray-protocol|test\/fixtures\/tray-protocol\/)/,
    consumers:
      /^(?:apps\/engine\/tray|packages\/workspace\/contracts\/tray-protocol|test\/integration\/engine\/(?:tray-|server-tray))/,
  },
  {
    name: 'Network producer and consumer compatibility',
    matches: isNetworkInput,
    consumers:
      /^(?:packages\/(?:protocol\/|workspace\/(?:contracts\/(?:library|network-|remote-)|network\/))|apps\/(?:cloud|web)\/|apps\/engine\/(?:network\/|library\/|conduit-mcp\/(?:conduit-network-|network-|remote-routing|requests\/|permissions\/network-))|test\/integration\/(?:cloud\/|engine\/network-)|tools\/deployment\/)/,
  },
];

const normalize = (file) => posix.normalize(file.replaceAll('\\', '/')).replace(/\/$/, '');

const NETWORK_INPUTS = [
  /^(?:apps\/(?:cloud|web)\/|packages\/protocol\/|tools\/deployment\/)/,
  /^apps\/engine\/(?:network\/|library\/|(?:main|compose|services)\.ts$)/,
  /^apps\/engine\/conduit-mcp\/(?:network-|remote-routing\.ts$|requests\/|permissions\/network-)/,
  /^packages\/workspace\/(?:network\/|contracts\/(?:library|remote-policy)\.ts$)/,
];

export function isNetworkInput(file) {
  const path = normalize(file);
  return NETWORK_INPUTS.some((pattern) => pattern.test(path));
}

function resolveFile(path, tracked) {
  if (tracked.has(path)) return path;
  const stem = path.replace(/\.[cm]?[jt]sx?$/, '');
  for (const suffix of ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']) {
    for (const candidate of [stem + suffix, `${path}/index${suffix}`]) {
      if (tracked.has(candidate)) return candidate;
    }
  }
}

function addEdge(reverse, dependency, consumer) {
  if (dependency === consumer) return;
  if (!reverse.has(dependency)) reverse.set(dependency, new Set());
  reverse.get(dependency).add(consumer);
}

function buildGraph(tracked) {
  const reverse = new Map();
  const fixtures = new Map();
  const resolvedPackages = new Map();
  for (const file of tracked) {
    if (!FIXTURE.test(file)) continue;
    const name = basename(file);
    if (!fixtures.has(name)) fixtures.set(name, []);
    fixtures.get(name).push(file);
  }

  for (const file of tracked) {
    if (!SOURCE.test(file) || !(SCRIPT.test(file) || file.endsWith('.css'))) continue;
    const content = readFileSync(file, 'utf8');
    const record = (specifier) => {
      if (!specifier.includes('/') && !fixtures.has(specifier)) return;
      const path = specifier.split(/[?#]/)[0];
      const relative = normalize(posix.join(dirname(file), path));
      const candidate = path.startsWith('.')
        ? resolveFile(relative, tracked)
        : path.includes('/') && tracked.has(path)
          ? path
          : undefined;
      if (candidate) addEdge(reverse, candidate, file);
      for (const fixture of fixtures.get(path) ?? []) addEdge(reverse, fixture, file);
    };
    if (file.endsWith('.css')) {
      for (const match of content.matchAll(/(?:url\(\s*|@import\s+)(?:['"])?([^'"()\s;]+)/g)) {
        const path = match[1];
        if (!/^(?:[a-z]+:|[/#])/i.test(path)) record(`./${path}`);
      }
    } else {
      const names = imports(file, content, false, { onLiteral: record, allowComputed: true });
      for (const name of names) {
        if (!name.startsWith('@conduit/')) continue;
        const owner = file.split('/').slice(0, 2).join('/');
        const key = `${owner}:${name}`;
        if (!resolvedPackages.has(key)) {
          resolvedPackages.set(key, resolveImport(file, name.split(/[?#]/)[0]));
        }
        const resolved = resolvedPackages.get(key);
        if (resolved && tracked.has(resolved)) addEdge(reverse, resolved, file);
      }
    }
  }
  return reverse;
}

function relatedTargets(seed, reverse, targets) {
  const seen = new Set();
  const found = new Set();
  const pending = [seed];
  for (const file of pending) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (targets.has(file)) found.add(file);
    for (const consumer of reverse.get(file) ?? []) pending.push(consumer);
  }
  return found;
}

function focusPaths(target, tracked) {
  if (tracked.has(target)) return [target];
  const children = [...tracked].filter((file) => file.startsWith(`${target}/`));
  if (children.length) return children;
  if (target.includes('/')) {
    const resolved = resolveFile(target, tracked);
    return resolved ? [resolved] : [];
  }
  return [...tracked].filter((file) => {
    if (!SOURCE.test(file) || DOC.test(file)) return false;
    const segments = file.split('/');
    const name = segments.pop().replace(/(?:\.test|\.stories)?\.[^/.]+$/, '');
    return name === target || segments.includes(target);
  });
}

/**
 * @param {{files: string[], tracked: string[], focus: boolean, base?: string}} input
 * @returns {{suites: string[], stories: string[], reasons: string[], full: boolean, platformFull: boolean}}
 */
export function selectImpact({ files, tracked, focus, base }) {
  const current = new Set(tracked.map(normalize));
  const targets = new Set([...current].filter((file) => SUITE.test(file) || STORY.test(file)));
  const selected = new Set();
  const reasons = [];
  const result = (full = false, platformFull = full, unitReasons = reasons) => {
    const paths = [...(full ? targets : selected)].sort();
    return {
      suites: paths.filter((file) => SUITE.test(file)),
      stories: paths.filter((file) => STORY.test(file)),
      reasons: unitReasons,
      full,
      platformFull,
    };
  };

  if (focus && (!files.length || files.some((file) => !file.trim())))
    throw new Error('Focus requires one file or feature.');
  const input = [...new Set(files.map(normalize))].sort();
  if (focus && input.length === 1 && targets.has(input[0])) {
    selected.add(input[0]);
    reasons.push(`Exact focus selects ${input[0]}.`);
    return result();
  }
  const seeds = focus ? [...new Set(input.flatMap((path) => focusPaths(path, current)))] : input;
  if (focus && !seeds.length) throw new Error(`No tracked path matches focus ${input[0]}.`);
  if (!seeds.length) return result();

  let platformFull = false;
  for (const file of focus ? [] : seeds) {
    if (!current.has(file)) {
      platformFull = true;
      reasons.push(
        `Full selection because ${file} is absent from the current tree${base ? ` and its previous consumers at ${base} may differ` : ''}.`,
      );
    } else if (GLOBAL.test(file) || MANIFEST.test(file)) {
      if (!targets.has(file)) platformFull = true;
      reasons.push(`Full selection because ${file} changes shared build or selection inputs.`);
    }
  }
  if (platformFull) return result(true);
  const unitFallbackReasons = reasons.length ? [...reasons] : undefined;

  let reverse;
  try {
    reverse = buildGraph(current);
  } catch (error) {
    reasons.push(
      `Full selection because the dependency graph could not be built: ${error.message}`,
    );
    return result(true, true, unitFallbackReasons);
  }

  let full = false;
  for (const path of targets) {
    if (!STORY.test(path)) continue;
    for (const entry of STORYBOOK_ENTRIES) addEdge(reverse, entry, path);
  }
  for (const file of seeds) {
    const direct = focus
      ? [file, ...(reverse.get(file) ?? [])].filter((path) => targets.has(path))
      : [];
    const related = direct.length ? new Set(direct) : relatedTargets(file, reverse, targets);
    const boundaries = [];
    if (!targets.has(file)) {
      for (const rule of BOUNDARIES) {
        if (!(rule.matches?.(file) ?? rule.inputs.test(file))) continue;
        for (const path of targets) if (rule.consumers.test(path)) related.add(path);
        boundaries.push(rule.name);
      }
    }
    for (const path of related) selected.add(path);
    if (related.size) {
      if (!focus || seeds.length === 1)
        reasons.push(
          `${file} selects ${related.size} suites or stories${boundaries.length ? ` through the graph and ${boundaries.join(', ')} rules` : ' through the graph'}.`,
        );
    } else if (DOC.test(file)) {
      reasons.push(`${file} is documentation with no known runtime or test consumers.`);
    } else if (!focus) {
      if (!hasPlatformOwner(file)) platformFull = true;
      full = true;
      reasons.push(`Full selection because ${file} has no mapped suites or stories.`);
    }
  }
  if (focus && !selected.size) throw new Error(`No suites or stories map to focus ${input[0]}.`);
  if (focus && seeds.length > 1)
    reasons.push(
      `Focus ${input[0]} selects ${selected.size} suites or stories across ${seeds.length} tracked paths.`,
    );
  return result(full || Boolean(unitFallbackReasons), platformFull, unitFallbackReasons);
}
