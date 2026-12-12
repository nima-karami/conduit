# Conduit Library test VM

Run from the repository root on Linux x86-64 with access to `/dev/kvm`.
The host needs QEMU (`qemu-system-x86_64` and `qemu-img`), Python 3 with Linux
pidfd support, Node.js, curl, OpenSSH, and one of `cloud-localds`,
`genisoimage`, or `xorriso`. The first boot needs internet access.

```sh
scripts/vm/library-vm.sh up
scripts/vm/library-vm.sh status
scripts/vm/library-vm.sh ssh uname -a
ssh -F ~/.cache/conduit-vm/ssh_config conduit-vm
```

`up` verifies the Ubuntu 24.04 image against Ubuntu's published SHA256SUMS
before caching it. With `gpgv` installed, it authenticates the checksum
manifest against Ubuntu's cloud image signing keyring at
`/usr/share/keyrings/ubuntu-cloudimage-keyring.gpg`. Without `gpgv`, it
prints a warning and verifies the checksum alone.
[Ubuntu documents its cloud image signatures and keyring](https://ubuntu.com/docs/public-images/public-images-reference/artifacts/#gpg-signatures).

The VM runs headless with two vCPUs and 2 GiB of RAM. SSH
uses a generated Ed25519 key for the guest user `conduit` and a loopback port
selected at each boot. To add the VM from Conduit's Add Machine dialog,
you can add this line to your own `~/.ssh/config` and enter `conduit-vm`
as the target. The VM script writes its config in the cache directory.

```sshconfig
Include ~/.cache/conduit-vm/ssh_config
```

Cloud-init installs the Linux x64 Node.js version pinned in
[build/runtime-pins.json](../../build/runtime-pins.json#L44-L53).
[The remote bootstrap reads the same pins](../../server/network/bootstrap.ts#L3).
The [remote SSH spec](../../docs/specs/2026-11-16-remote-ssh.md#L64)
documents the Node 24.18.0 runtime.

## Check the guest

Build the current checkout and fetch the pinned Linux runtime before running
the check. The test uses the same headless controller and runtime push path as
`net-ssh-bootstrap`, with OpenSSH and the supplied config.

```sh
npm run build
node build/fetch-runtime.mjs --platform linux --arch x64
node scripts/vm/library-vm-check.mjs --ssh-config ~/.cache/conduit-vm/ssh_config
```

The script checks SSH authentication, cloud-init's Node install, and that the
remote server boots and links. It then drops the guest's network interface,
expects an SSH transport failure and Conduit's live link to drop within
25 seconds, then checks that both recover after a 30-second guest timer
restores the interface. The bootstrap can leave the installed remote runtime
in the guest.

The check exits 0 when all checks pass, 1 when a check fails, and 3 when the
wired checks pass but Library forwarding or refusal reports `NOT YET WIRED`.

## Stop or remove the VM

Files under `~/.cache/conduit-vm/` include the image, writable overlay, seed
ISO, SSH key, SSH config, known hosts, console log, and QEMU runtime files.
`down` requests ACPI shutdown and falls back to SIGTERM for the tracked
QEMU process. `reset` stops the VM, discards guest changes, and boots a fresh
overlay backed by the same base image.

```sh
scripts/vm/library-vm.sh down
scripts/vm/library-vm.sh status
rm -rf ~/.cache/conduit-vm
```
