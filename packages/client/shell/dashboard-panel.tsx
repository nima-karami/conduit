import {
  createContext,
  type HTMLAttributes,
  type Ref,
  useCallback,
  useContext,
  useRef,
} from 'react';
import { useSurface } from '../motion/surfaces';

/**
 * The page the panels below stand on, as what it shows. Null where they take no part in the motion:
 * the page is off screen, or on a phone, which is one surface already.
 */
export const PanelPage = createContext<string | null>(null);

interface DashPanelProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'header' | 'article' | 'aside' | 'section';
  /**
   * `main` for the one panel every page has, otherwise an id of its own. Null draws the element
   * without a panel, where a page is split or whole depending on what it shows.
   */
  surface: string | null;
  /** What it shows, where another content can stand in the same element. */
  shows?: string;
  /** The row that opened it. */
  from?: () => DOMRect | null;
  ref?: Ref<HTMLElement>;
}

export function DashPanel({
  as: Tag = 'div',
  surface,
  shows,
  from,
  className,
  ref,
  ...rest
}: DashPanelProps) {
  const element = useRef<HTMLElement | null>(null);
  const attach = useCallback(
    (node: HTMLElement | null) => {
      element.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const page = useContext(PanelPage);
  const main = surface === 'main';
  useSurface(
    element,
    page === null || surface === null
      ? null
      : {
          id: surface,
          layer: 'page',
          home: main ? undefined : 'main',
          shows: shows ?? (main ? page : undefined),
          from,
        },
  );
  const classes = surface === null ? className : `${className ?? ''} dash__panel`.trim();
  return <Tag ref={attach} className={classes} {...rest} />;
}

/** Where an element stands, for a panel that grows from it. */
export const rectOf = (selector: string) => () =>
  document.querySelector(selector)?.getBoundingClientRect() ?? null;
