import type { ComponentEntry } from './components.mjs';

export interface CoverageList {
  notYet: string[];
  exempt: { id: string; reason: string }[];
}
export interface CoverageInput {
  components: ComponentEntry[];
  screens: readonly string[];
  stories: { file: string; covers: string[] }[];
  lists: Record<string, CoverageList>;
  baseline: string[] | null;
  baselineScreens?: readonly string[] | null;
  historicalCoverage?: readonly string[];
  retired?: readonly { id: string; reason: string }[];
}
export function coverageProblems(input: CoverageInput): string[];
export function storyCovers(source: string, file: string): string[];
export function coverageBaseline(root: string): {
  commit: string | null;
  ids: string[] | null;
  screens: string[] | null;
  historicalCoverage: string[];
};

export function main(root?: string): void;
