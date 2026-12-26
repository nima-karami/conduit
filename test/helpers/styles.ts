import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * A stylesheet with its local `@import`s written out where they stand, which is what the bundlers
 * ship. A test that read the file alone would miss every theme and trait.
 */
export function readStyles(file = 'packages/client/styles.css'): string {
  return readFileSync(file, 'utf8').replace(/^@import "(\.[^"]+)";$/gm, (_, path: string) =>
    readStyles(join(dirname(file), path)),
  );
}
