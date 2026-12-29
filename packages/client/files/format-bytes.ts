const KB = 1024;
const MB = 1024 * KB;

export function formatBytes(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** "4.5 of 12.6 MB": both in the unit of the total, which is said once. */
export function loadedOfTotal(loaded: number, size: number): string {
  const unit = size < MB ? KB : MB;
  return `${(loaded / unit).toFixed(1)} of ${formatBytes(size)}`;
}
