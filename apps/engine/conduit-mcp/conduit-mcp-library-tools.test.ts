import { describe, expect, it } from 'vitest';
import { BUILT_IN_PROFILES } from '../../../packages/workspace/conduit-mcp/policy-profiles';
import { TOOL_GROUPS, TOOL_SPECS } from '../../../packages/workspace/conduit-mcp/tool-policy';
import { LIBRARY_TOOL_NAMES } from '../../../packages/workspace/contracts/library';
import { toolSchemas } from './tool-schemas';

describe('Library tool catalog', () => {
  it('lists the Library group after machines, in catalog order', () => {
    const tools = [
      'browse_library',
      'search_library',
      'read_library',
      'submit_library_proposal',
      'record_friction',
      'read_friction',
      'submit_worker_report',
      'cancel_task',
    ];
    expect(
      toolSchemas()
        .slice(-3)
        .map((tool) => tool.name),
    ).toEqual(tools.slice(0, 3));
    expect(TOOL_GROUPS.at(-1)).toEqual({ group: 'library', tools });
  });

  it('allows each Library tool in every built-in profile', () => {
    for (const profile of BUILT_IN_PROFILES) {
      for (const tool of LIBRARY_TOOL_NAMES) {
        expect(profile.rules[tool]?.decision).toBe('allow');
        expect(TOOL_SPECS[tool]?.access).toEqual(['off', 'on']);
      }
    }
  });

  it.each([
    ['browse_library', ['collection', 'path', 'cursor'], undefined],
    ['search_library', ['query', 'collection', 'kind'], ['query']],
    ['read_library', ['path', 'offset', 'limit'], ['path']],
  ] as const)('advertises only the accepted arguments for %s', (name, properties, required) => {
    const schema = toolSchemas().find((tool) => tool.name === name)?.inputSchema;
    expect(schema?.additionalProperties).toBe(false);
    expect(Object.keys(schema?.properties ?? {})).toEqual(properties);
    expect(schema?.required).toEqual(required);
  });
});
