import type { Section } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import { usePeopleNetwork } from './use-people';

export function usePeopleNav(): ReturnType<Section['useNav']> {
  const { here } = usePeopleNetwork();
  if (!here) return { children: [] };
  return {
    count: here.people.length,
    children: [
      {
        id: 'roles',
        label: STR.roles,
        place: { view: 'dashboard', section: 'people', page: 'roles' },
      },
      ...(here.may('activity.see')
        ? [
            {
              id: 'activity',
              label: STR.activity,
              place: { view: 'dashboard', section: 'people', page: 'activity' } as const,
            },
          ]
        : []),
    ],
  };
}
