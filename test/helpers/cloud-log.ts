import { vi } from 'vitest';

export type CloudRecord = {
  event: string;
  severity: string;
  version: string;
  trace_id?: string;
  stack_trace?: string;
  attributes?: Record<string, unknown>;
  error?: { type: string; code?: string; frames: string[]; group: string };
};

/** Conduit Cloud writes to standard output. This holds what it writes from here to the restore. */
export function captureCloudLog() {
  let text = '';
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    text += String(chunk);
    return true;
  });
  const records = (): CloudRecord[] =>
    text
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
  return {
    text: () => text,
    records,
    of: (event: string) => records().filter((r) => r.event === event),
    restore: () => spy.mockRestore(),
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}
