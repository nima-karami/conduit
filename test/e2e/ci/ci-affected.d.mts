export interface Hunk {
  start: number;
  count: number;
}
export interface Change {
  path: string;
  status: 'A' | 'M' | 'D';
  hunks?: Hunk[];
  versionOnly?: boolean;
}
export interface Affected {
  kind: 'none' | 'full' | 'names';
  names: string[];
  reasons: string[];
}
export const MAP_SCHEMA: 3;
export function isE2eIrrelevant(path: string): boolean;
export function parseNameStatus(text: string): Change[];
export function parseZeroContextDiff(
  text: string,
): Record<string, { absent: boolean; hunks: Hunk[] }>;
export function withMapBuildHunks(
  changed: Change[],
  map: { builtFrom: string },
  cwd?: string,
): Change[];
export function markVersionOnly(changed: Change[], base: string, cwd?: string): Change[];
interface ScenarioUsage {
  imports: Record<string, string[]>;
  mcp: string[];
}
export const OTHER_PLATFORM_FILES: readonly string[];
export function runsOnlyElsewhere(path: string, imports: Record<string, string[]>): boolean;
export function registeredToolNames(dir: string): string[];
export function scenarioUsage(dir: string, toolNames?: string[]): ScenarioUsage;
export function selectAffected(
  changed: Change[],
  ctx: {
    // Loosely typed on purpose: the selector must reject an old-schema map it reads from state.
    map: { schema?: number; builtFrom: string; scenarios: Record<string, unknown> } | null;
    all: string[];
    scenarioPaths?: Map<string, string>;
    core: string[];
    excluded?: string[];
    usage?: ScenarioUsage;
  },
): Affected;
