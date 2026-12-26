# Conduit test VM

Run from the repository root on Linux x86-64 with access to `/dev/kvm`.
The host needs QEMU (`qemu-system-x86_64` and `qemu-img`), Python 3 with Linux
pidfd support, Node.js, curl, OpenSSH, and one of `cloud-localds`,
`genisoimage`, or `xorriso`. The first boot needs internet access.

```sh
tools/vm/library-vm.sh up
tools/vm/library-vm.sh status
tools/vm/library-vm.sh ssh uname -a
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
selected at each boot. The VM script writes its SSH config in the cache directory.

Cloud-init installs the Linux x64 Node.js version pinned in
[packages/runtime/runtime-pins.json](../../packages/runtime/runtime-pins.json#L44-L53).

## Stop or remove the VM

Files under `~/.cache/conduit-vm/` include the image, writable overlay, seed
ISO, SSH key, SSH config, known hosts, console log, and QEMU runtime files.
`down` requests ACPI shutdown and falls back to SIGTERM for the tracked
QEMU process. `reset` stops the VM, discards guest changes, and boots a fresh
overlay backed by the same base image.

```sh
tools/vm/library-vm.sh down
tools/vm/library-vm.sh status
rm -rf ~/.cache/conduit-vm
```
