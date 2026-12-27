export interface TableSort<C extends string = string> {
  readonly column: C;
  /** Turned round from the column's own way. */
  readonly reversed: boolean;
}

export interface TableView<C extends string = string, G extends string = string> {
  readonly sort: TableSort<C>;
  readonly group: G;
  readonly hidden: readonly C[];
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Two cells of a column, A to Z. An empty one counts as after every name. */
export const compareCells = (a: string, b: string): number =>
  a && b ? names.compare(a, b) : Number(!a) - Number(!b);

/** The columns a person ticks on and off, as the header's menu takes them. */
export const columnChoices = <C extends string>(
  heading: string,
  columns: readonly C[],
  labels: Record<C, string>,
  hidden: readonly C[],
  change: (hidden: C[]) => void,
) => ({
  heading,
  options: columns.map((value) => ({
    value,
    label: labels[value],
    shown: !hidden.includes(value),
  })),
  toggle: (value: string) =>
    change(
      hidden.includes(value as C)
        ? hidden.filter((other) => other !== value)
        : [...hidden, value as C],
    ),
});
