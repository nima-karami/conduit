import type { ServerMethods } from '../../../packages/workspace/contracts/server-protocol';

type Mutate = ServerMethods['sessions.mutate']['params'];

/** A move naming a space of the Cloud, made one into this machine's project for it. Null when there is none to be had. */
export async function inSpace(
  params: Mutate,
  projectOf: (space: string) => Promise<string | null>,
): Promise<Mutate | null> {
  if (params.mutation.op !== 'setProject' || params.mutation.space === undefined) return params;
  const { space, ...mutation } = params.mutation;
  const projectId = await projectOf(space).catch(() => null);
  return projectId === null ? null : { ...params, mutation: { ...mutation, projectId } };
}
