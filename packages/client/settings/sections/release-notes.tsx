import { useLayoutEffect, useRef } from 'react';
import { IconChevron } from '../../icons';
import { ReleaseNotesPage } from '../../release-notes/release-notes-page';
import { CHROME_STR } from '../../shell/chrome-strings';

export function AboutReleaseNotes({
  installedVersion,
  onBack,
}: {
  installedVersion?: string;
  onBack: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    backRef.current?.focus();
  }, []);

  return (
    <div className="about about--relnotes">
      <div className="about__subhead">
        <button
          ref={backRef}
          type="button"
          className="iconbtn"
          aria-label={CHROME_STR.back}
          onClick={onBack}
        >
          <IconChevron size={15} className="about__backicon" aria-hidden />
        </button>
        <span className="about__subtitle">{CHROME_STR.releaseNotes.tab}</span>
      </div>
      <ReleaseNotesPage installedVersion={installedVersion} />
    </div>
  );
}
