import type { CloudContext } from '../module';

/** Whether the owner agreed to everyone who would see their session in this space. Call it in the transaction that writes. */
export function agreedTo(
  ctx: CloudContext,
  space: string,
  owner: string,
  people: readonly string[],
) {
  const agreed = new Set(people);
  return ctx.spaceMembers(space).every((person) => person === owner || agreed.has(person));
}
