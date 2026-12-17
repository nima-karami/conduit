export interface CompositionItem {
  id: string;
  name: string;
  count: number;
  storyId: string | null;
}

export interface CompositionList {
  storyId: string;
  items: CompositionItem[];
}

export const COMPOSITION_LIST = 'conduit/composition/list';
export const COMPOSITION_OUTLINE = 'conduit/composition/outline';
export const COMPOSITION_REQUEST = 'conduit/composition/request';
