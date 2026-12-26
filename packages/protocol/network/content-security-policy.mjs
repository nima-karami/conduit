function checkedOrigin(origin) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'https:') throw Error('Expected an HTTPS origin');
  return url;
}

// Without deployment arguments these are the offline HTML policies. Only HTTP headers
// can enforce frame-ancestors, so the image builder also supplies the embedding origin.
export function clientPolicy(origin, previewSuffix) {
  const rules = ["default-src 'self'", "script-src 'self'"];
  if (origin === undefined && previewSuffix === undefined) rules.push("connect-src 'self'");
  else {
    if (typeof previewSuffix !== 'string' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(previewSuffix))
      throw Error('Expected a preview domain');
    rules.push(
      `connect-src 'self' wss://${checkedOrigin(origin).host}`,
      `frame-src https://*.${previewSuffix}`,
      "frame-ancestors 'none'",
    );
  }
  return [
    ...rules,
    "worker-src 'self' blob:",
    "font-src 'self'",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "media-src 'none'",
    "child-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function previewBootstrapPolicy(origin) {
  const rules = [
    "default-src 'none'",
    "script-src 'self'",
    "worker-src 'self'",
    "frame-src 'self'",
    "base-uri 'none'",
  ];
  if (origin !== undefined) rules.push(`frame-ancestors ${checkedOrigin(origin).origin}`);
  return rules.join('; ');
}

export function previewPagePolicy(development = false) {
  return [
    "default-src 'none'",
    "connect-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "media-src 'self'",
    development ? "worker-src 'self'" : "worker-src 'none'",
    "base-uri 'none'",
    // `development` is a localhost page, whose forms go back to the machine that served it.
    development ? "form-action 'self'" : "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}
