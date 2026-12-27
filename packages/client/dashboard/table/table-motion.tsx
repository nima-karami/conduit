import type { RefObject } from 'react';
import { useRemovable } from '../../components/row-removal';
import { type OrderChange, useMovingRows } from '../../motion/moving-rows';
import { type Group, useUnfolding } from '../../motion/unfolding';

// The motion of the lists that the first load has (../agents): downloaded after it.

/** A row, and not the picture of one that has gone. */
const ROWS = ':scope > [data-key]:not([aria-hidden])';
const keyOf = (element: HTMLElement) => element.dataset.key ?? null;

const TABLE: Group = {
  blocks: '.dtable__body > [data-key]:not([aria-hidden])',
  lines: '.dtable__body > [role="row"]:not(.dtable__group)',
  chevron: '.dtable__fold svg',
  owns: (heading, row) => row.dataset.group === heading.dataset.group,
};

export function TableMotion({
  body,
  order,
  folded,
  held,
  takes,
}: {
  body: RefObject<HTMLDivElement | null>;
  order: readonly string[];
  folded: string;
  held: boolean;
  takes: (change: OrderChange) => boolean;
}) {
  useUnfolding(body, folded, TABLE);
  useRemovable(useMovingRows(body, order, keyOf, held, ROWS, takes));
  return null;
}

export function ListMotion({
  list,
  order,
}: {
  list: RefObject<HTMLDivElement | null>;
  order: readonly string[];
}) {
  useRemovable(useMovingRows(list, order, keyOf, false, ROWS));
  return null;
}
