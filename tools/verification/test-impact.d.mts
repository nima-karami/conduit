export function isNetworkInput(file: string): boolean;

export function selectImpact(input: {
  files: string[];
  tracked: string[];
  focus: boolean;
  base?: string;
}): {
  suites: string[];
  stories: string[];
  reasons: string[];
  full: boolean;
  platformFull: boolean;
};
