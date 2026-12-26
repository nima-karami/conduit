import { expect, it } from 'vitest';
import { toolSchemas } from './tool-schemas';

it('omits retired enrollment inputs and tools', () => {
  const networkTools = [
    'submit_library_proposal',
    'record_friction',
    'submit_worker_report',
    'read_friction',
    'cancel_task',
  ];
  const schemas = toolSchemas();
  for (const name of ['open_session', 'send_message']) {
    const tool = schemas.find((entry) => entry.name === name);
    expect(tool).toBeDefined();
    expect(tool?.inputSchema).not.toHaveProperty('oneOf');
  }
  for (const name of networkTools) {
    expect(schemas.map((tool) => tool.name)).not.toContain(name);
  }
});
