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
export function storiesToVisit(input: {
  stories: Record<string, string[]>;
  preview: string[];
  changed: string[];
  all: boolean;
}): string[];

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
