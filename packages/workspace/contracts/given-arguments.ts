/** JSON has no undefined: an option left out would arrive as null, which the engine refuses. */
export function givenArguments(args: readonly unknown[]): unknown[] {
  return args.slice(0, args.findLastIndex((arg) => arg !== undefined) + 1);
}
