export const TERMINAL_IMAGE_BYTES = 8 * 1024 * 1024;
export const TERMINAL_IMAGE_COUNT = 8;

export function isTerminalAttachmentPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    Array.from(value).every((char) => char >= ' ' && (char < '\x7f' || char >= '\xa0'))
  );
}
