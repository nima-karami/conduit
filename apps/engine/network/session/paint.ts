const HISTORY_BYTES = 256 * 1024;
export function snapshot(history: readonly string[], screen: string): string {
  let bytes = 0;
  let first = history.length;
  while (first > 0) {
    bytes += Buffer.byteLength(history[first - 1]) + 2;
    if (bytes > HISTORY_BYTES) break;
    first -= 1;
  }
  return first === history.length ? screen : `${history.slice(first).join('\r\n')}\r\n${screen}`;
}
