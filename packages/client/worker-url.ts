/**
 * Where a bundled worker is. A page served over http can sit at any depth (/invite/:token) and the
 * app goes on in place from it, with no <base> (base-uri 'none'), so there it is the site's root.
 * Desktop loads its page from a file, with the workers beside it.
 */
export function workerUrl(file: string, page: string = document.baseURI): string {
  return /^https?:/i.test(page) ? `/${file}` : `./${file}`;
}
