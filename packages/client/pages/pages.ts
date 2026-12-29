import { createElement } from 'react';
import { onDemandView } from '../on-demand-view';
import type { FullPage } from '../shell/seams';
import { EntryWaiting } from './entry-page';
import { SignInPage } from './sign-in';

const waiting = () => createElement(EntryWaiting, { error: null, retry: () => {}, own: {} });
const ContinuePage = onDemandView(
  async () => (await import('./continue-as')).ContinuePage,
  waiting,
);
const ConnectPage = onDemandView(async () => (await import('./connect')).ConnectPage, waiting);
const InvitePage = onDemandView(
  async () => (await import('../sharing/invite-page')).InvitePage,
  waiting,
);

/** `:name` stands for one part of the address. */
const PAGES: readonly FullPage[] = [
  { path: '/sign-in', Page: SignInPage },
  { path: '/desktop/:id', Page: ContinuePage },
  { path: '/join/:code', Page: ConnectPage },
  { path: '/invite/:token', Page: InvitePage },
];

export function findPage(
  pathname: string,
  pages: readonly FullPage[] = PAGES,
): FullPage | undefined {
  const parts = pathname.split('/');
  return pages.find(({ path }) => {
    const pattern = path.split('/');
    return (
      pattern.length === parts.length &&
      pattern.every((part, i) => (part.startsWith(':') ? parts[i] !== '' : part === parts[i]))
    );
  });
}
