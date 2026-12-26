import { useContext } from 'react';
import { NavigationContext } from '../../shell/seams';
export function LibraryLink({ onClose }: { onClose(): void }) {
  const nav = useContext(NavigationContext);
  return (
    <button
      type="button"
      className="btn"
      disabled={!nav}
      onClick={() => {
        onClose();
        nav?.go({ view: 'dashboard', section: 'library' });
      }}
    >
      Open Library
    </button>
  );
}
