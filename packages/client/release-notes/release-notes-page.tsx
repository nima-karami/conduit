import { useEffect, useState } from 'react';
import { type ChangelogEntry, changelogEntries } from '../../workspace/workbench/changelog';
import { readChangelog } from '../bridge';
import { CHROME_STR } from '../shell/chrome-strings';
import { ReleaseNotesMarkdown } from './release-notes-markdown';
import './release-notes-page.css';

const STR = CHROME_STR.releaseNotes;

type Load =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; entries: ChangelogEntry[] };

export function ReleaseNotesPage() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  useEffect(() => {
    if (load.state !== 'loading') return;
    let current = true;
    readChangelog().then(
      (text) => {
        if (current) setLoad({ state: 'ready', entries: text ? changelogEntries(text) : [] });
      },
      () => {
        if (current) setLoad({ state: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [load.state]);

  if (load.state === 'failed') {
    return (
      <p className="relnotes__status" data-release-notes="failed">
        <span role="alert">{STR.failed}</span>
        <button type="button" className="btn btn--sm" onClick={() => setLoad({ state: 'loading' })}>
          {STR.retry}
        </button>
      </p>
    );
  }
  if (load.state === 'loading') return <div data-release-notes="loading" aria-busy="true" />;
  if (load.entries.length === 0)
    return (
      <p className="relnotes__status" data-release-notes="empty">
        {STR.empty}
      </p>
    );

  return (
    <div className="relnotes" data-release-notes="ready">
      {load.entries.map(({ version, body }) => (
        <section key={version} className="relnotes__version" data-release-version={version}>
          <h2 className="setgroup__title">{version}</h2>
          {body ? (
            <div className="relnotes__entries">
              <ReleaseNotesMarkdown markdown={body} />
            </div>
          ) : (
            <p className="relnotes__status">{STR.noBody}</p>
          )}
        </section>
      ))}
    </div>
  );
}
