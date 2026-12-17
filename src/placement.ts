import type { ToolName } from './conduit-mcp/tool-policy';

export interface SpaceRuleChange {
  key: string;
  tool: ToolName;
  effect: 'allow_starts' | 'limit_stops';
}

export interface PlacementConfirm {
  guests: string[];
  rules: string[];
}
