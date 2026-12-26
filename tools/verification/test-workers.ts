import { parseCLI } from 'vitest/node';
import { localWorkerBudget } from './test-budget.mjs';

export function localTestWorkers(cpus?: number, memory?: number, args = process.argv.slice(2)) {
  const { options } = parseCLI(['vitest', ...args], { allowUnknownOptions: true });
  // Watch mode defaults to half the CPUs. Preserve it even for `vitest run --watch`.
  const watch = options.watch ?? !options.run;
  return localWorkerBudget(cpus, memory, watch);
}
