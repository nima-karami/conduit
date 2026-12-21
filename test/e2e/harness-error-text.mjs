import { inspect } from 'node:util';

// `stack` alone hides an AggregateError's `errors`, a `cause`, and a failed child's stderr and exit
// code. Depth 4 reaches the cause of an error inside a nested aggregate.
export function errorText(error) {
  return inspect(error, { depth: 4 });
}
