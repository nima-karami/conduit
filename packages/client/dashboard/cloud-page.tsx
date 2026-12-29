import { type ReactNode, useSyncExternalStore } from 'react';
import { CLOUD_UNREACHABLE } from '../host/cloud-strings';
import { useNetworkStore } from '../shell/seams';
import './cloud-page.css';

const CLOUD_STR = { unreachable: CLOUD_UNREACHABLE, retry: 'Retry' } as const;

/** A section's page. While the Cloud can't be reached it says so once and dims what it last knew. */
export function CloudPage({ children }: { children: ReactNode }) {
  const store = useNetworkStore();
  const offline = useSyncExternalStore(store.subscribe, store.status) === 'offline';
  return (
    <>
      {offline && (
        <div className="cloud-page__banner" role="status">
          {CLOUD_STR.unreachable}
          <button type="button" className="btn btn--sm" onClick={() => store.retry()}>
            {CLOUD_STR.retry}
          </button>
        </div>
      )}
      <div className="cloud-page" data-stale={offline || undefined}>
        {children}
      </div>
    </>
  );
}
