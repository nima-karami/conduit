import type { Plugin } from 'vite';
import { catalogue, isTestSource } from '../checks/components.mjs';

const moduleId = 'virtual:conduit-components';
const resolvedId = `\0${moduleId}`;

export function componentCatalogue(repo: string): Plugin {
  return {
    name: 'conduit-component-catalogue',
    resolveId(id) {
      if (id === moduleId) return resolvedId;
    },
    load(id) {
      if (id === resolvedId) return `export const components = ${JSON.stringify(catalogue(repo))};`;
    },
    handleHotUpdate({ file, server, modules }) {
      const path = file.replaceAll('\\', '/');
      if (isTestSource(path) || !/\/(?:packages\/client|packages\/ui)\/.*\.tsx?$/.test(path))
        return;
      const module = server.moduleGraph.getModuleById(resolvedId);
      if (module) return [...modules, module];
    },
  };
}
