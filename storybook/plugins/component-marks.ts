import { relative } from 'node:path';
import type { Plugin } from 'vite';
import { componentsIn } from '../checks/components.mjs';

export function componentMarks(repo: string): Plugin {
  return {
    name: 'conduit-component-marks',
    enforce: 'pre',
    transform(source, id) {
      const file = relative(repo, id).replaceAll('\\', '/');
      if (!/^webview\/.*\.tsx$/.test(file)) return;
      const names = componentsIn(source, id).map(({ name }) => name);
      if (names.length === 0) return;
      return `${source}\nglobalThis.__conduitMark?.(${JSON.stringify(file)}, { ${names.join(', ')} });\n`;
    },
  };
}
