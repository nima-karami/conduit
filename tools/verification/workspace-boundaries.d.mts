export function resolveImport(from: string, name: string): string | null;
export function imports(
  file: string,
  text: string,
  runtimeOnly?: boolean,
  options?: { onLiteral?: (value: string) => void; allowComputed?: boolean },
): Set<string>;
export function violation(from: string, to: string): string | null;
export function check(roots?: string[]): void;
export function placementError(file: string): string | null;
