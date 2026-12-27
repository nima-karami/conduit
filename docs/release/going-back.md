# Going back from a Preview to Stable

> Written, not yet tried on any system. Each system's steps are tried once before Previews are published
> ([spec](../specs/2026-12-26-preview-and-stable.md) §6).

**What stays:** your sessions, settings and messages. Agents keep running, unless the Preview brought another version of
`hc`, the program that holds the terminals. Then they end when the older Conduit starts.

**What may be lost:** when a Preview changed how a file is stored, that file goes back to how it was before the first
Preview. The newer file is kept in `state-backups`, inside the profile folder. You may have to sign in again.

## 1. Before you start

1. In **Settings → About → Versions**, choose **Stable**. If it says that macOS still installs a version when you quit, quit,
   open Conduit once more, and go on with that version.
2. Download the last Stable from the [releases page](https://github.com/nima-karami/conduit/releases). Don't install it yet.
3. Quit Conduit.

## 2. Run the command

Put the Preview's version, such as `0.86.0-preview.12`, in place of `<version>`.

**Windows** (PowerShell):

```powershell
$p = "$env:APPDATA\conduit"
& "$p\runtime\<version>\node.exe" "$p\runtime\<version>\server\main.js" --go-back --user-data $p
```

**macOS:**

```sh
p="$HOME/Library/Application Support/conduit"
"$p/runtime/<version>/node" "$p/runtime/<version>/server/main.js" --go-back --user-data "$p"
```

**Linux:**

```sh
p="${XDG_CONFIG_HOME:-$HOME/.config}/conduit"
"$p/runtime/<version>/node" "$p/runtime/<version>/server/main.js" --go-back --user-data "$p"
```

It ends with "Now install the older version." If it says something else, it changed no file: do what it says and run it again.

## 3. Install the Stable

- **Windows:** run the installer. Don't uninstall the Preview first: uninstalling stops your agents.
- **macOS:** open the `.dmg` and replace Conduit in Applications.
- **Linux:** start the older AppImage, or install the older `.deb` with `sudo dpkg -i <file>`.

Then start Conduit.
