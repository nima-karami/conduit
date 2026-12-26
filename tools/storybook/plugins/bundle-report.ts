import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';

const withSlashes = (path: string) => path.replaceAll('\\', '/');

/** The files a stylesheet loads. Vite inlines them, so its module graph never names them. */
export function stylesheetFiles(file: string, read = (path: string) => readFileSync(path, 'utf8')) {
  const files = new Set<string>();
  const pending = [file];
  for (const sheet of pending) {
    const text = read(sheet).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of text.matchAll(/(?:url\(\s*|@import\s+(?!url\())(["']?)([^"')\s]+)\1/g)) {
      const target = match[2];
      if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(target)) continue;
      const path = resolve(dirname(sheet), target.split(/[?#]/)[0]);
      if (files.has(path)) continue;
      files.add(path);
      if (path.endsWith('.css')) pending.push(path);
    }
  }
  return [...files];
}

export function bundleReport(repo: string): Plugin {
  return {
    name: 'conduit-bundle-report',
    generateBundle(_, bundle) {
      const modules = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          for (const id of Object.keys(output.modules)) modules.add(id);
        }
      }

      const repoFile = (id: string) => {
        const path = id.split('?')[0];
        if (!isAbsolute(path)) return;
        const file = withSlashes(relative(repo, path));
        if (
          !file.startsWith('../') &&
          !isAbsolute(file) &&
          !file.startsWith('tools/storybook/node_modules/')
        ) {
          return file;
        }
      };
      const importsOf = (entry: string) => {
        const seen = new Set<string>();
        const pending = [entry];
        const files = new Set<string>();
        while (pending.length) {
          const id = pending.pop();
          if (id === undefined || seen.has(id)) continue;
          seen.add(id);
          const file = repoFile(id);
          if (file) files.add(file);
          if (file?.endsWith('.css')) {
            for (const path of stylesheetFiles(join(repo, file)))
              files.add(withSlashes(relative(repo, path)));
          }
          const info = this.getModuleInfo(id);
          if (info) pending.push(...info.importedIds, ...info.dynamicallyImportedIds);
        }
        return [...files].sort();
      };

      const stories: Record<string, string[]> = {};
      let preview: string[] = [];
      for (const id of this.getModuleIds()) {
        const file = repoFile(id);
        if (file === 'tools/storybook/preview.tsx') preview = importsOf(id);
        if (file?.startsWith('tools/storybook/stories/') && file.endsWith('.stories.tsx')) {
          stories[file] = importsOf(id);
        }
      }

      this.emitFile({
        type: 'asset',
        fileName: 'story-modules.json',
        source: JSON.stringify({
          modules: [...modules].map(withSlashes).sort(),
          stories,
          preview,
          build: JSON.parse(
            readFileSync(join(repo, 'tools/storybook/out/build-inputs.json'), 'utf8'),
          ),
        }),
      });
    },
  };
}
