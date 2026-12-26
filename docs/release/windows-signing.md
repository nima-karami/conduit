# Windows code signing (enabling it later)

The Windows release workflow uses electron-builder to sign and timestamp the
installer when signing credentials are set. With empty credentials it builds an
unsigned installer. When `CSC_LINK` is set, the workflow also checks the
packaged Windows tray executable's signature.

## Enable signing

1. Obtain a code-signing certificate as a **PFX** (OV/EV). Azure Trusted Signing is not wired:
   it needs `win.azureSignOptions` in
   `apps/desktop/packaging/electron-builder.json` and its own secrets instead of the two below.
2. Add repo **secrets**:
   - `CSC_LINK` — the PFX as a base64 string (or an https URL to it).
   - `CSC_KEY_PASSWORD` — the PFX password.
3. Re-run the release workflow. electron-builder detects the secrets, signs `Conduit-Setup-*.exe`,
   and timestamps via `win.signtoolOptions.rfc3161TimeStampServer`
   (`http://timestamp.digicert.com`, set in `apps/desktop/packaging/electron-builder.json`) so the signature outlives the
   cert's expiry.

The signing env hook lives in `.github/workflows/release.yml` (the
`npx electron-builder --win` step). When the secrets are unset they pass as empty strings and
the build stays unsigned.

## Invariants when signing

- **Do NOT hardcode `win.signtoolOptions.publisherName` while builds are unsigned.** It is
  intentionally absent. electron-builder derives the publisher (and `app-update.yml`'s
  `publisherName`) from the certificate's subject CN once a cert is present. Hardcoding it on an
  unsigned build embeds `publisherName` into `app-update.yml`, which makes electron-updater
  demand a matching Authenticode signature on every download and **reject all (unsigned)
  auto-updates** — this is exactly what broke 0.1.13→0.2.0. If you ever do set it explicitly, it
  **must** equal the certificate's subject CN, and only once signing is actually live.
- Signing must **not** change `artifactName` (`Conduit-Setup-${version}.exe`) or the
  `latest.yml` / `.blockmap` asset names — a rename 404s auto-update. Signing only changes the
  bytes inside the installer, never its name.
