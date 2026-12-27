# Signing Conduit for macOS

A Mac installs an update only if it is signed by the same certificate as the installed app.
Conduit uses one self-signed certificate, for the owner's own Macs. It is not an Apple Developer ID,
so a freshly downloaded copy still needs the Gatekeeper step below.

| What | Where | Secret |
|---|---|---|
| Certificate and private key (`.p12`) | your backups, and the `MAC_CSC_LINK` secret | yes |
| Its password | your password manager, and the `MAC_CSC_KEY_PASSWORD` secret | yes |
| Its fingerprint | `apps/desktop/packaging/mac-signing.json`, committed | no |

Both secrets live in a GitHub environment named `mac-signing`, not in the repository's own secrets.
Any workflow on any pushed branch can read repository secrets. This environment can be used only by
`v*` tags, and its jobs wait for the owner's approval.

**What approval doesn't protect against:** anything signed in to GitHub as you. That includes an agent
on a computer where `gh` uses your account. It could approve a job, or remove the protection. GitHub
also lets administrators skip the wait by default. After setup, open **Settings → Environments →
mac-signing** and clear the option that lets administrators bypass the protection rules.

## Set up signing (once, on a Mac)

You need a checkout, Node, and the `gh` command signed in to an account that can manage the
repository's secrets. Run this yourself. An agent should never hold the password or the `.p12`.

1. Make a folder outside the repository and outside anything iCloud syncs, which often includes
   Documents and Desktop. Then see what will happen:

   ```sh
   mkdir -p ~/conduit-signing
   node tools/release/mac-signing-cert.mjs create --backup ~/conduit-signing/conduit.p12 --dry-run
   ```

2. Run it again without `--dry-run`. It asks for a new password twice: 16 to 128 characters, without
   spaces, double quotes or backslashes. It never shows the password or the key, and it doesn't touch
   your login keychain or trust settings.
3. It then says what it will change on GitHub. Type `store` to agree. It creates the `mac-signing`
   environment, reads its protection back, and stores the two secrets only if the protection is in
   place. Any other answer changes nothing on GitHub. To do it later:

   ```sh
   node tools/release/mac-signing-cert.mjs store-secrets --backup ~/conduit-signing/conduit.p12
   ```

4. Commit `apps/desktop/packaging/mac-signing.json`. The release refuses to publish Mac files without it.

The script refuses to replace a backup, a recorded fingerprint or existing secrets. It also refuses an
existing `mac-signing` environment that lacks the protection. Delete that environment under
**Settings → Environments**, then run `store-secrets`.

## Back it up

1. Copy the `.p12` to at least two places that aren't this Mac, such as an encrypted drive and a
   password manager that stores files. Save the password in your password manager.
2. Check each copy. This asks for the password and fails if the copy or the password is wrong:

   ```sh
   /usr/bin/openssl pkcs12 -in /Volumes/Backup/conduit.p12 -noout
   ```

3. Check the backups, then delete this copy: `rm ~/conduit-signing/conduit.p12`.

GitHub can't give a secret back, so the stored secret is not a backup.

## What a release does

`release.yml` publishes Windows and Linux first. The Mac job then waits for you: open the run on
GitHub, choose **Review deployments**, and approve `mac-signing`. Approve only a tag you made
yourself, because the job runs the code in that tag with the certificate. If nobody approves, GitHub
ends the job after 30 days. Windows and Linux are already out, and Macs stay on their version.

After approval, `build-mac` signs the app, checks that the app,
`node` and `conduit-hc` carry the committed fingerprint, and uploads the `.dmg`, the `.zip` and their
blockmaps. `latest-mac.yml`, which tells installed apps about the update, goes last.

- Before signing is set up, `mac-signing-check` says so and the release has no Mac files. Nothing waits
  for approval.
- If the environment exists without its protection, the check fails and no Mac job runs.
- With neither secret set, `build-mac` says so and publishes no Mac files. With only one, it fails.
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

1. Delete both secrets, and `apps/desktop/packaging/mac-signing.json`. Keep the environment.

   ```sh
   gh secret delete MAC_CSC_LINK --env mac-signing
   gh secret delete MAC_CSC_KEY_PASSWORD --env mac-signing
   ```

2. Set up signing again with a new backup file, commit the new fingerprint and release.
3. Install that version by hand on every Mac, as above.

If only the secrets are gone and you still have the `.p12` and its password, run `store-secrets`
instead. Nothing changes for installed apps. The certificate is valid for 20 years, and `notAfter` in
`apps/desktop/packaging/mac-signing.json` has the exact date.

**If the key may have leaked, replace it as above, soon.** Whoever has it can sign an update that your
Macs accept, although they would also need to get it into a Conduit release. A self-signed certificate
can't be revoked, so each Mac stays exposed until the new version is installed by hand. Treat a
compromised npm package as a possible leak: `npm ci` runs on the same machine before the secrets
arrive, so a bad package in an approved release could read them.

## Known limits

- The `.dmg` file itself isn't signed. The app inside it is, and that is what updates check.
- Conduit offers itself for folders and text files as an alternate, so it never takes over a type that
  another app handles. macOS may still open a type with Conduit if no other app claims it.

## Build "Conduit Test"

Test updates with a separate app, never with the release certificate. It has its own identifier
(`com.nimakarami.conduit.test`), profile folder (`conduit-test`) and update feed. On a Mac:

```sh
node apps/desktop/packaging/fetch-runtime.mjs
mkdir -p ~/conduit-test
node tools/release/mac-signing-cert.mjs throwaway --out ~/conduit-test/a.p12
node tools/release/mac-test-build.mjs --version 1.0.0 --feed http://127.0.0.1:8123/ --cert ~/conduit-test/a.p12
node tools/release/mac-test-build.mjs --version 1.0.1 --feed http://127.0.0.1:8123/ --cert ~/conduit-test/a.p12
```

Each command compiles the app itself, from a temporary copy of your working tree with that version in
`package.json`. The app and its background service then carry the same version, as in a real release,
and your checkout isn't changed. Each build lands in `dist/mac-test/<version>/`. Install 1.0.0, then
serve the 1.0.1 folder at the feed address. To test a refused update, build 1.0.1 with a second
throwaway certificate, or with `--unsigned` in place of `--cert`, and a different `--out` folder.

## How the signing step works

electron-builder doesn't list untrusted certificates, so `identity` stays `null` in
[electron-builder.json](../../apps/desktop/packaging/electron-builder.json) and
[apps/desktop/packaging/mac-sign.mjs](../../apps/desktop/packaging/mac-sign.mjs) signs from the `afterPack` hook. It signs the frameworks,
the helper apps, `node` and `conduit-hc`, then the app. It takes `CONDUIT_MAC_KEYCHAIN` and
`CONDUIT_MAC_SHA256`. With neither, the build is unsigned and loses its `app-update.yml`, so it never
looks for updates. With only one, the build fails.

On a GitHub-hosted runner, `codesign` finds the certificate only in a keychain on the user's search
list, so [tools/release/mac-keychain.mjs](../../tools/release/mac-keychain.mjs) adds the temporary keychain there. It puts
the earlier list back when it deletes the keychain, or when creating it fails. It never changes the
list on your own Mac.
