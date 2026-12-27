# Previews

A Preview is a build of `main` soon after a change: [the spec](../specs/2026-12-26-preview-and-stable.md). To return to
Stable, see [Going back](going-back.md).

## Make one

On GitHub: **Actions → Preview → Run workflow**, branch `main`. It checks the commit against the last Stable, then builds,
installs and opens the app on Windows and Linux. It publishes only when **Publish the Preview that this makes** is ticked.

## Two settings on GitHub

Only the owner can make them, once. The first can be made as soon as `main` has the check **all-checks** and it has run
there once. The second is needed only for the Mac.

### 1. `main` accepts only checked pull requests

**What it protects:** today anything signed in with write access can push to `main` without a check, by mistake or not. Once
Previews start by themselves, such a push reaches the machines on Preview.

**Without it:** Previews for Windows and Linux still work, and each still waits for its checks. The Mac must keep waiting for
the owner's click, because anyone who can change `main` could then use the signing certificate.

1. Open the repository, then **Settings**. On the left, under "Code, planning, and automation": **Rulesets**, and again **Rulesets**.
2. **New ruleset → New branch ruleset**.
3. **Ruleset name:** `main`.
4. Change **Disabled** to **Active**.
5. **Bypass list:** leave it empty. Then the rule should also hold for you, and for agents that use your account.
6. **Target branches → Add a target**, and choose the default branch.
7. Tick these four, and leave the others as they are:
   - **Restrict deletions**
   - **Require a pull request before merging**, with **0** required approvals. You can't approve your own.
   - **Require status checks before merging** (GitHub also writes "to pass"). Type `all-checks` and press **+**. If a source is asked for, choose
     **GitHub Actions**. Clear **Require branches to be up to date before merging**: `main` is checked again after each merge.
   - **Block force pushes**
8. **Create**.

**To see that it works:** the page of an open pull request lists `all-checks` as **Required**.

**What changes:** nobody pushes to `main` directly any more. A release's version change comes through a pull request too. Mac
checks are not required, because GitHub may have no Mac.

**To undo it:** open the ruleset and set it to **Disabled**.

### 2. A signing environment for Previews

**What it protects:** the certificate. A Mac installs an update only if it is signed like the installed app, so a Preview
needs the same certificate as a release. Today every use waits for the owner's click. This second place gives it to `main` only,
without the click. **Make setting 1 first:** it is what makes `main` safe enough for that.

**Without it:** the Mac part of each Preview waits for a click, or the Mac gets no Preview. Windows and Linux don't wait.

1. **Settings → Environments → New environment**.
2. Name: `mac-preview-signing`, then **Configure environment**.
3. Don't tick **Required reviewers**.
4. Clear **Allow administrators to bypass configured protection rules**, then **Save protection rules**.
5. **Deployment branches → Selected branches and tags → Add deployment branch or tag rule**. Ref type **Branch**, name `main`, then **Add rule**.
   Without this, any branch could use the certificate.
6. The certificate and its password go in as the environment's secrets `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD`. **Wait with this step** until the
   Mac's workflow exists. It comes with a command that asks for the password and stores both, as in [Signing on macOS](macos-signing.md).
   GitHub can't give the stored ones back, so the backup of the certificate is needed. Never paste either into a chat or give them to an agent.

Leave `mac-signing` as it is: releases keep waiting for the owner's click.

**What neither setting protects against:** anything signed in to GitHub as the owner can change these settings. That includes an
agent on a computer where `gh` uses the owner's account.
