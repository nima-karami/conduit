export interface CompositionItem {
  id: string;
  name: string;
  count: number;
  depth: number;
  storyId: string | null;
}

export interface CompositionList {
  storyId: string;
  items: CompositionItem[];
}

export const COMPOSITION_PANEL = 'conduit/composition/panel';
export const COMPOSITION_LIST = 'conduit/composition/list';
export const COMPOSITION_OUTLINE = 'conduit/composition/outline';
export interface CompositionSubscription {
  storyId: string;
  active: boolean;
  id: string | null;
}

export const COMPOSITION_REQUEST = 'conduit/composition/request';
export const COMPOSITION_READY = 'conduit/composition/ready';
