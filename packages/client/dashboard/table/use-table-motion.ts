import { onDemand, useOnDemand } from '../../on-demand';

const code = onDemand(() =>
  import('./table-motion').then(({ TableMotion, ListMotion }) => ({ TableMotion, ListMotion })),
);

/** Null until it is here. */
export const useTableMotion = () => useOnDemand(code, true);
