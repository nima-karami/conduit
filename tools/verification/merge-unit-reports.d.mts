export const UNIT_PARTS: number[];
export function mergeUnitReports(
  inventory: { file: string }[],
  reports: Record<number, { success: boolean; testResults: { name: string; status: string }[] }>,
  root?: string,
): { success: boolean; testResults: { name: string; status: string }[] };
