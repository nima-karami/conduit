import { relative } from 'node:path';
import type { Plugin } from 'vite';
import { componentsIn, isTestSource, parseSource } from '../checks/components.mjs';

export function markComponents(source: string, id: string, file: string) {
  const names = componentsIn(source, id).map(({ name }) => name);
  if (names.length === 0) return;
  const locals = new Map<string, string>();
  const imports: string[] = [];
  let defaultExport = '';
  let serial = 0;
  const binding = () => {
    let name: string;
    do {
      name = `__conduitComponent${++serial}`;
    } while (source.includes(name));
    return name;
  };
  for (const node of parseSource(source, id).body) {
    if (node.type === 'ExportDefaultDeclaration' && names.includes('default')) {
      const declaration = node.declaration;
      if ('id' in declaration && declaration.id) locals.set('default', declaration.id.name);
      else if (declaration.type === 'Identifier') locals.set('default', declaration.name);
      else {
        const name = binding();
        locals.set('default', name);
        const prefix = source.slice(node.start, declaration.start).replace(/[^\r\n]+/g, '');
        const suffix = source.slice(declaration.end, node.end).replace(/[^\r\n]+/g, '');
        source = `${source.slice(0, node.start)}const ${name} = ${prefix}${source.slice(declaration.start, declaration.end)};${suffix}${source.slice(node.end)}`;
        defaultExport = `export default ${name};`;
      }
    }
    if (node.type !== 'ExportNamedDeclaration') continue;
    for (const specifier of node.specifiers) {
      const name =
        specifier.exported.type === 'Identifier'
          ? specifier.exported.name
          : specifier.exported.value;
      if (!names.includes(name)) continue;
      const local =
        specifier.local.type === 'Identifier' ? specifier.local.name : specifier.local.value;
      if (!node.source) locals.set(name, local);
      else {
        const alias = binding();
        imports.push(
          `import { ${JSON.stringify(local)} as ${alias} } from ${JSON.stringify(node.source.value)};`,
        );
        locals.set(name, alias);
      }
    }
  }
  const members = names.map((name) => `${JSON.stringify(name)}: ${locals.get(name) ?? name}`);
  return `${source}\n${imports.join('\n')}\n${defaultExport}\nglobalThis.__conduitMark?.(${JSON.stringify(file)}, { ${members.join(', ')} });\n`;
}

export function componentMarks(repo: string): Plugin {
  return {
    name: 'conduit-component-marks',
    enforce: 'pre',
    transform(source, id) {
      const file = relative(repo, id).replaceAll('\\', '/');
      if (!isTestSource(file) && /^(?:packages\/client|packages\/ui)\/.*\.tsx$/.test(file))
        return markComponents(source, id, file);
    },
  };
}
