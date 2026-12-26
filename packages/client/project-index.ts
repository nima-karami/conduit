import { canonicalPath } from '@conduit/workspace/canonical-path';
import * as monaco from 'monaco-editor';

/**
 * `uri.toString()` → the canonical path it was built from. Populated by `fileUri`, so it
 * covers every indexed file and every open tab; the opener reads it to turn a navigation
 * result back into the exact path the tab store already uses.
 */
const uriToPath = new Map<string, string>();

/** Canonical file:// URI for an absolute path (shared by CodeViewer + the index so
 *  the opened file and its background model are the SAME model).
 *
 *  `Uri.file`, not `Uri.parse`: parsing `file:///C:/a/c#/mod.ts` reads `#/mod.ts` as a
 *  FRAGMENT (and `?…` as a query), so the key silently loses everything past it. */
export function fileUri(path: string): monaco.Uri {
  const canonical = canonicalPath(path);
  // Forward slashes on purpose: `Uri.file` only treats `\` as a separator when Monaco
  // thinks it is on Windows, and the unit suite also runs on the Linux CI runner.
  const uri = monaco.Uri.file(canonical.replace(/\\/g, '/'));
  uriToPath.set(uri.toString(), canonical);
  return uri;
}

/** The canonical path behind a model / navigation-result URI. */
export function pathForUri(uri: monaco.Uri): string {
  return uriToPath.get(uri.toString()) ?? canonicalPath(uri.path);
}

// Project sources reach the TS service as extraLibs, not as models — see
// packages/client/language-tools/ts-project.ts. Models exist only for open tabs and for whichever file a
// navigation lands in.
