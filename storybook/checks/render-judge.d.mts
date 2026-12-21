import type { HostFault } from '../host/story-host';

export interface StoryVisit {
  id: string;
  theme: string;
  ready: boolean;
  storyError: string | null;
  consoleErrors: string[];
  pageErrors: string[];
  foreignRequests: string[];
  faults: HostFault[];
  expectedErrors: string[];
}

export function visitProblemDetail(visit: StoryVisit, interruption?: string): string;

export function judgeVisit(visit: StoryVisit): string[];
interface StorySelection {
  stories: Record<string, string[]>;
  preview: string[];
  build: string[];
  changed: string[];
}
export function everyStoryReason(input: StorySelection): string | null;
export function storiesToVisit(input: StorySelection & { all: boolean }): string[];

export function indexedStoryIds(
  entries: Record<string, { id: string; type: string; importPath: string }>,
  modulePaths: string[],
  selectedPaths: string[],
  all: boolean,
): string[];

export function unseenPrivateComponents(
  components: readonly { id: string; exported: boolean }[],
  visits: readonly (readonly string[])[],
): string[];

export function motionSettings(motion: unknown): {
  media: 'reduce' | 'no-preference';
  global: 'on' | 'off';
};

export function storyMedia(parameters?: { motion?: unknown; forcedColors?: unknown }): {
  media: { reducedMotion: 'reduce' | 'no-preference'; forcedColors: 'active' | 'none' };
  global: 'on' | 'off';
};
