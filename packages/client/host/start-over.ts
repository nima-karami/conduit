let remember = () => {};
/** What the page keeps for itself before it is loaded anew. */
export function rememberWith(keep: () => void): void {
  remember = keep;
}

/**
 * Browsers remember a module that failed to download for as long as the page lives, so importing it
 * again fails without asking the server. Does nothing while the server can't be reached: a reload
 * would replace the app with the browser's own error page. Asks as the reload will: the Cloud takes
 * any other method only from a page that names itself.
 */
export async function startOver(): Promise<void> {
  const back = await fetch(location.pathname, { cache: 'no-store' }).then(
    (answer) => answer.ok,
    () => false,
  );
  if (!back) return;
  remember();
  location.reload();
}
