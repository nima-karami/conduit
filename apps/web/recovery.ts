import { finality, networkErrorCode } from '@conduit/protocol/network/result';

/** With a sign-in that really ended, the next try finds that out and shows the sign-in page. */
function canPass(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = networkErrorCode.safeParse(error.code);
  return code.success && finality(code.data, 'call') === 'passing';
}
export async function connectWhenAvailable<T>(
  connect: () => Promise<T>,
  waiting: () => void,
): Promise<T> {
  let delay = 1000;
  for (;;) {
    try {
      return await connect();
    } catch (error) {
      if (!canPass(error)) throw error;
      if (delay === 1000) waiting();
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 30000);
    }
  }
}

/** Nothing of the app is there yet, so this is plain DOM. */
export function cannotConnect(element: HTMLElement, reload: () => void) {
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'btn';
  again.textContent = 'Reload';
  again.addEventListener('click', reload);
  element.replaceChildren('Conduit could not connect. ', again);
}

export function watchChunks() {
  let shown = false;
  function missing() {
    if (shown) return;
    shown = true;
    window.dispatchEvent(new Event('conduit:chunk-missing'));
  }
  const chunk = (url: string) => url.startsWith(`${location.origin}/chunks/`);
  // Resource timing also sees imports whose loader catches the rejection.
  const observer =
    typeof PerformanceObserver === 'undefined'
      ? null
      : new PerformanceObserver((list) => {
          for (const item of list.getEntries()) {
            const status = (item as PerformanceResourceTiming).responseStatus;
            if ((status === 404 || status === 410) && chunk(item.name)) missing();
          }
        });
  observer?.observe({ entryTypes: ['resource'] });
  function failure(error: unknown) {
    if (
      error instanceof Error &&
      /import|module/i.test(error.message) &&
      error.message.includes(`${location.origin}/chunks/`)
    )
      missing();
  }
  const rejected = (event: PromiseRejectionEvent) => failure(event.reason);
  const failed = (event: ErrorEvent) => failure(event.error);
  window.addEventListener('unhandledrejection', rejected);
  window.addEventListener('error', failed);
  return () => {
    observer?.disconnect();
    window.removeEventListener('unhandledrejection', rejected);
    window.removeEventListener('error', failed);
  };
}
