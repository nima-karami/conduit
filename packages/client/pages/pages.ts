import { onDemandView } from '../on-demand-view';
import type { FullPage } from '../shell/seams';
import { SignInPage } from './sign-in';

const ContinuePage = onDemandView(async () => (await import('./continue-as')).ContinuePage);
const ConnectPage = onDemandView(async () => (await import('./connect')).ConnectPage);
const InvitePage = onDemandView(async () => (await import('../sharing/invite-page')).InvitePage);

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
