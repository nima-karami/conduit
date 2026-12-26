import type { ReactNode } from 'react';
import { createFakeNetwork } from '../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  peopleDirectory,
} from '../../../packages/client/dashboard/people/people.fake';
import {
  type PeopleNetwork,
  usePeopleNetwork,
} from '../../../packages/client/dashboard/people/use-people';
import { NetworkStage } from './dashboard';

/** A piece of People or sharing by itself, in a network with people, roles and machines. */
export function PeopleStage({
  answers,
  directory = peopleDirectory,
  children,
}: {
  answers?: Record<string, unknown>;
  directory?: typeof peopleDirectory;
  children: ReactNode;
}) {
  return (
    <NetworkStage
      network={createFakeNetwork({ directory, cloud: createPeopleCloud(answers).cloud })}
    >
      {children}
    </NetworkStage>
  );
}

function Here({ children }: { children(here: PeopleNetwork): ReactNode }) {
  const { here, loaded } = usePeopleNetwork();
  return here && loaded.value ? children(here) : null;
}

/** The same, for a page that is handed the network it shows. */
export const withPeople = (
  page: (here: PeopleNetwork) => ReactNode,
  answers?: Record<string, unknown>,
) => (
  <PeopleStage answers={answers}>
    <Here>{page}</Here>
  </PeopleStage>
);
