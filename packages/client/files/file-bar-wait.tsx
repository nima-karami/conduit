import { type JSX, useEffect, useState } from 'react';
import { LevelWater } from '../loading/level-water';
import { useFileBytes } from './file-progress';
import { loadedOfTotal } from './format-bytes';
import './file-bar-wait.css';

/** A load over sooner than this needs no figures. */
const FIGURES_AFTER_MS = 1000;

/** What the file bar holds while its file is on the way from another machine. */
export function FileBarWait({ path, waiting }: { path: string; waiting: boolean }): JSX.Element {
  const bytes = useFileBytes(path);
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setDue(true), FIGURES_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setDue(false);
    };
  }, [waiting]);
  const share = bytes ? bytes.loaded / bytes.size : null;
  return (
    <>
      {waiting && due && bytes && (
        <span className="file-bar-wait__figures">{loadedOfTotal(bytes.loaded, bytes.size)}</span>
      )}
      <LevelWater share={waiting ? share : undefined} />
    </>
  );
}
