/** `cookies` is what `document.cookie` reads before the relay has said anything. */
export function injectSocket(html: string, cookies = '') {
  const first = html.match(/^\uFEFF?\s*(?:<!doctype\s+html[^>]*>)?/i)?.[0] ?? '';
  const data = cookies ? ` data-cookies="${encodeURIComponent(cookies)}"` : '';
  return `${first}<script src="/__conduit/socket.js"${data}></script>${html.slice(first.length)}`;
}
