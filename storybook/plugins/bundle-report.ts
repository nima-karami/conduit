import { isAbsolute, relative } from 'node:path';
import type { Plugin } from 'vite';

const withSlashes = (path: string) => path.replaceAll('\\', '/');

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
          !file.startsWith('storybook/node_modules/')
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
          const info = this.getModuleInfo(id);
          if (info) pending.push(...info.importedIds, ...info.dynamicallyImportedIds);
        }
        return [...files].sort();
      };

      const stories: Record<string, string[]> = {};
      let preview: string[] = [];
      for (const id of this.getModuleIds()) {
        const file = repoFile(id);
        if (file === 'storybook/preview.tsx') preview = importsOf(id);
        if (file?.startsWith('storybook/stories/') && file.endsWith('.stories.tsx')) {
          stories[file] = importsOf(id);
        }
      }

      this.emitFile({
        type: 'asset',
        fileName: 'story-modules.json',
        source: JSON.stringify({ modules: [...modules].map(withSlashes).sort(), stories, preview }),
      });
    },
  };
}
