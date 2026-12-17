export interface ComponentEntry {
  id: string;
  name: string;
  file: string;
  exported: boolean;
  importedBy: string[];
}
export function componentsIn(source: string, file: string): Omit<ComponentEntry, 'importedBy'>[];
export function parseSource(
  source: string,
  file: string,
): import('oxc-parser').ParseResult['program'];
export function sourceFiles(root: string, suffix: string): string[];
export function catalogue(root: string): ComponentEntry[];
