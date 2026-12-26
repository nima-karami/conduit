import { availableParallelism } from 'node:os';

// Reserve room for the controller and other applications. A worker may also
// spawn an Engine or a browser, so available CPU slots alone are insufficient.
export function localWorkerBudget(
  cpus = availableParallelism(),
  memory = process.availableMemory(),
  watch = false,
) {
  const cpuLimit = Math.floor(cpus * (watch ? 0.5 : 0.8));
  const memoryLimit = Math.floor((memory * 0.8 - 1024 ** 3) / (768 * 1024 ** 2));
  return Math.max(1, Math.min(cpuLimit, memoryLimit));
}
