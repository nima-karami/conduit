export function isProductionSource(file: string) {
  return /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.tsx?$/.test(file);
}
