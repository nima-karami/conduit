import { expectTypeOf, it } from 'vitest';
import type { AgentNode } from '../../src/agent-node';
import type { Session } from '../../src/types';

it('allows sessions as tree nodes and keeps tree nodes out of session code', () => {
  expectTypeOf<Session>().toMatchTypeOf<AgentNode>();
  expectTypeOf<AgentNode>().not.toMatchTypeOf<Session>();
});
