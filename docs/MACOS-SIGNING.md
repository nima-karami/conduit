# Signing Conduit for macOS

A Mac installs an update only if it is signed by the same certificate as the installed app.
Conduit uses one self-signed certificate, for the owner's own Macs. It is not an Apple Developer ID,
so a freshly downloaded copy still needs the Gatekeeper step below.

| What | Where | Secret |
|---|---|---|
| Certificate and private key (`.p12`) | your offline backup, and the `MAC_CSC_LINK` secret | yes |
| Its password | your password manager, and the `MAC_CSC_KEY_PASSWORD` secret | yes |
| Its fingerprint | `build/mac-signing.json`, committed | no |

## Set up signing (once, on a Mac)

You need a checkout, Node, and the `gh` command signed in to an account that can manage the
repository's secrets. Run this yourself. An agent should never hold the password or the `.p12`.

1. Choose a folder outside the repository for the backup, then see what will happen:

   ```sh
   node tools/mac-signing-cert.mjs create --backup ~/Documents/conduit-signing.p12 --dry-run
   ```

2. Run it again without `--dry-run`. It asks for a new password twice: 16 to 128 characters, without
   spaces, double quotes or backslashes. It never shows the password or the key, and it doesn't touch
   your login keychain or trust settings.
3. Type `store` when it offers to save the two GitHub secrets. Any other answer skips this. To do it
   later:

   ```sh
   node tools/mac-signing-cert.mjs store-secrets --backup ~/Documents/conduit-signing.p12
   ```

4. Commit `build/mac-signing.json`. The release refuses to publish Mac files without it.

The script refuses to replace a backup, a recorded fingerprint or existing secrets.

## Back it up

Copy the `.p12` to at least two places that aren't this Mac, such as an encrypted drive and a
password manager that stores files. Keep the password with one of them, not only in your head. GitHub
can't give a secret back, so the repository is not a backup.

## What a release does

`release.yml` publishes Windows and Linux first. `build-mac` then signs the app, checks that the app,
`node` and `conduit-hc` carry the committed fingerprint, and uploads the `.dmg`, the `.zip` and their
blockmaps. `latest-mac.yml`, which tells installed apps about the update, goes last.

- With neither secret set, the job says so and publishes no Mac files. With only one, it fails.
- If it fails before `latest-mac.yml`, no Mac sees the release. Rerun the failed job.
- The secrets must keep their `MAC_` names. The Windows job reads `CSC_LINK`, and would sign the
  Windows installer with this certificate.

## Install the first signed version

An unsigned Conduit can't update itself to a signed one, so each Mac needs one manual install.

1. Quit Conduit.
2. Download `Conduit-<version>-mac-arm64.dmg` from the release, open it, and drag Conduit to
   Applications. Replace the old copy.
3. Clear the download mark, then open it:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Conduit.app
   open /Applications/Conduit.app
   ```

Sessions and settings stay, because the profile folder doesn't change. Later versions arrive through
**Relaunch to update**. A copy that still has the download mark, or that runs from the disk image,
can't update: macOS runs it from a temporary path.

## If the certificate is lost, leaked or replaced

Installed apps refuse updates signed by any other certificate. They keep working at their current
version. To recover:

1. Delete the two secrets with `gh secret delete`, and remove `build/mac-signing.json`.
2. Set up signing again, commit the new fingerprint and release.
3. Install that version by hand on every Mac, as above.

If only the secrets are gone and you still have the `.p12` and its password, run `store-secrets`
instead. Nothing changes for installed apps. If the key leaked, replace it: whoever has it can sign an
update that your Macs accept. The certificate is valid for 20 years, and `notAfter` in
`build/mac-signing.json` has the exact date.

## Build "Conduit Test"

Test updates with a separate app, never with the release certificate. It has its own identifier
(`com.nimakarami.conduit.test`), profile folder (`conduit-test`) and update feed. On a Mac:

```sh
npm run build
node build/fetch-runtime.mjs
node tools/mac-signing-cert.mjs throwaway --out ~/conduit-test/a.p12
node tools/mac-test-build.mjs --version 1.0.0 --feed http://127.0.0.1:8123/ --cert ~/conduit-test/a.p12
node tools/mac-test-build.mjs --version 1.0.1 --feed http://127.0.0.1:8123/ --cert ~/conduit-test/a.p12
```

Create `~/conduit-test` first. Each build lands in `dist/mac-test/<version>/`. Install 1.0.0, then
serve the 1.0.1 folder at the feed address. To test a refused update, build 1.0.1 with a second
throwaway certificate, or with `--unsigned` in place of `--cert`, and a different `--out` folder.

## How the signing step works

electron-builder doesn't list untrusted certificates, so `identity` stays `null` in `package.json` and
[build/mac-sign.mjs](../build/mac-sign.mjs) signs from the `afterPack` hook. It signs the frameworks,
the helper apps, `node` and `conduit-hc`, then the app. It takes `CONDUIT_MAC_KEYCHAIN` and
`CONDUIT_MAC_SHA256`. With neither, the build is unsigned and loses its `app-update.yml`, so it never
looks for updates. With only one, the build fails.
