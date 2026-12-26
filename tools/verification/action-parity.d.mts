interface Action {
  file: string;
  line: number;
  kind: 'menu' | 'palette' | 'control' | 'command' | 'shortcut';
  label: string;
  id?: string;
  binding?: string;
  tag?: string;
  event?: string;
}
export function extractActions(file: string, text: string): Action[];
export function missingActions(baseline: Action[], current: Action[]): Action[];
