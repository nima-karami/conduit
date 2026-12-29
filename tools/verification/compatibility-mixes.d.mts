export interface Mix {
  web: number;
  cloud: number;
  engine: number;
  label: string;
}
export interface MixResult {
  mix: string;
  passed: boolean;
  seconds: number;
}
export const MIXES: Mix[];
export function checkMixes(
  mixes: readonly Mix[],
  check: (mix: Mix) => Promise<number | null>,
  done: (results: MixResult[]) => void,
): Promise<MixResult[]>;
