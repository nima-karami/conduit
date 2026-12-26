import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect } from 'vitest';

export const remoteMachine = '12345678-1234-4123-8123-123456789abc';
export const remoteHandle = qualify(remoteMachine, 'reader-7');

export function expectNoMachineAddresses(root: ParentNode) {
  expect(root.textContent ?? '').not.toContain('machine:');
  for (const label of root.querySelectorAll('[title], [aria-label]')) {
    expect(label.getAttribute('title') ?? '').not.toContain('machine:');
    expect(label.getAttribute('aria-label') ?? '').not.toContain('machine:');
  }
}
