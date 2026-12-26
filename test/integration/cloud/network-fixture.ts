import { onTestFinished } from 'vitest';
import { startFixture } from './start-fixture';

export const createFixture = (options?: Parameters<typeof startFixture>[0]) =>
  startFixture(options, onTestFinished);
