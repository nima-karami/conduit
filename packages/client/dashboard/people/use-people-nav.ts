import type { Section } from '../../shell/seams';
import { usePeopleNetwork } from './use-people';

export function usePeopleNav(): ReturnType<Section['useNav']> {
  return { count: usePeopleNetwork().here?.people.length };
}
