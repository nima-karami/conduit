import { type ReactNode, useEffect, useState } from 'react';

export function ViewerLifecycle({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(true);

  useEffect(() => {
    if (!new URLSearchParams(location.search).has('viewerLifecycle')) return;
    const toggle = () => setMounted((value) => !value);
    window.addEventListener('storybook:toggle-viewer', toggle);
    return () => window.removeEventListener('storybook:toggle-viewer', toggle);
  }, []);

  return mounted ? (
    <div data-viewer-mounted style={{ height: '100%' }}>
      {children}
    </div>
  ) : null;
}
