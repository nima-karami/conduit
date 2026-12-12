#!/usr/bin/env bash
set -euo pipefail
umask 077

state="$HOME/.cache/conduit-vm"
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
image=noble-server-cloudimg-amd64.img
image_url=https://cloud-images.ubuntu.com/noble/current
base="$state/$image"
disk="$state/overlay.qcow2"
seed="$state/seed.iso"
pidfile="$state/qemu.pid"
monitor="$state/monitor.sock"
key="$state/id_ed25519"
config="$state/ssh_config"

qemu_control() {
  python3 - "$pidfile" "$monitor" "$1" <<'PY'
import os
from pathlib import Path
import select
import signal
import socket
import sys

pidfile, monitor, action = sys.argv[1:]
try:
    pid = int(Path(pidfile).read_text())
    with os.fdopen(os.pidfd_open(pid)) as process:
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        if not any(a == b"-pidfile" and b == os.fsencode(pidfile) for a, b in zip(args, args[1:])):
            sys.exit(1)
        if action == "stop":
            poll = select.poll()
            poll.register(process, select.POLLIN)
            try:
                with socket.socket(socket.AF_UNIX) as conn:
                    conn.settimeout(2)
                    conn.connect(monitor)
                    conn.sendall(b"system_powerdown\n")
            except OSError as error:
                print(f"QEMU monitor: {error}", file=sys.stderr)
            else:
                if poll.poll(20_000):
                    sys.exit(0)
            signal.pidfd_send_signal(process.fileno(), signal.SIGTERM)
            if not poll.poll(5_000):
                sys.exit("QEMU did not exit after SIGTERM")
except (FileNotFoundError, ProcessLookupError):
    sys.exit(int(action != "stop"))
PY
}

prepare_base() {
  [[ -f "$base" ]] && return
  curl -fL --retry 2 "$image_url/SHA256SUMS" -o "$state/SHA256SUMS"
  curl -fL --retry 2 "$image_url/$image" -o "$base.part"
  local digest
  digest=$(awk -v image="$image" '$2 == image || $2 == "*" image {print $1}' "$state/SHA256SUMS")
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]] || { echo "Missing Ubuntu checksum for $image" >&2; return 1; }
  printf '%s  %s\n' "$digest" "$base.part" | sha256sum --check -
  mv -- "$base.part" "$base"
}

prepare_guest() {
  [[ -f "$disk" && -f "$seed" ]] && return
  if [[ ! -f "$key" ]]; then
    ssh-keygen -q -t ed25519 -N '' -C conduit-vm -f "$key"
  fi
  local version url checksum
  read -r version url checksum < <(node -e '
    const { version, url, sha256 } = require(process.argv[1])["linux-x64"].node;
    console.log(version, url, sha256);
  ' "$repo/build/runtime-pins.json")
  cat > "$state/user-data" <<CLOUD
#cloud-config
ssh_pwauth: false
users:
  - name: conduit
    shell: /bin/bash
    sudo: 'ALL=(ALL) NOPASSWD:ALL'
    lock_passwd: true
    ssh_authorized_keys:
      - $(ssh-keygen -y -f "$key")
runcmd:
  - |
    set -eu
    archive=/var/cache/conduit-node.tar.gz
    curl -fL --retry 2 --max-time 90 '$url' -o "\$archive"
    printf '%s  %s\\n' '$checksum' "\$archive" | sha256sum --check -
    install -d /opt/conduit-node
    tar -xzf "\$archive" -C /opt/conduit-node --strip-components=1
    ln -sf /opt/conduit-node/bin/node /usr/local/bin/node
    test "\$(/usr/local/bin/node --version)" = 'v$version'
    rm -- "\$archive"
CLOUD
  printf 'instance-id: conduit-vm\nlocal-hostname: conduit-vm\n' > "$state/meta-data"
  rm -f -- "$seed.part"
  if command -v cloud-localds >/dev/null; then
    cloud-localds "$seed.part" "$state/user-data" "$state/meta-data"
    echo "Cloud-init seed built with cloud-localds"
  elif command -v genisoimage >/dev/null; then
    genisoimage -quiet -output "$seed.part" -volid cidata -joliet -rock "$state/user-data" "$state/meta-data"
    echo "Cloud-init seed built with genisoimage"
  else
    xorriso -as mkisofs -quiet -output "$seed.part" -volid cidata -joliet -rock "$state/user-data" "$state/meta-data"
    echo "Cloud-init seed built with xorriso"
  fi
  mv -- "$seed.part" "$seed"
  if [[ ! -f "$disk" ]]; then
    qemu-img create -f qcow2 -F qcow2 -b "$base" "$disk.part"
    mv -- "$disk.part" "$disk"
  fi
}

up() {
  if ! qemu_control status; then
    prepare_base
    prepare_guest
    rm -f -- "$pidfile" "$monitor"
    local port
    port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    printf '%s\n' "$port" > "$state/port"
    cat > "$config" <<CONFIG
Host conduit-vm
    HostName 127.0.0.1
    User conduit
    Port $port
    IdentityFile "$key"
    IdentitiesOnly yes
    UserKnownHostsFile "$state/known_hosts"
    StrictHostKeyChecking accept-new
CONFIG
    qemu-system-x86_64 -enable-kvm -cpu host -smp 2 -m 2048 \
      -display none -daemonize -pidfile "$pidfile" -monitor "unix:$monitor,server=on,wait=off" \
      -serial "file:$state/console.log" \
      -drive "file=$disk,if=virtio,format=qcow2" -drive "file=$seed,media=cdrom,readonly=on,format=raw" \
      -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$port-:22" 9>&-
  fi
  if ! timeout 180 bash -s -- "$config" <<'WAIT'
until ssh -n -F "$1" -o BatchMode=yes -o ConnectTimeout=3 conduit-vm true 2>/dev/null; do
  sleep 2
done
WAIT
  then
    echo "SSH did not answer within 180 seconds. See $state/console.log." >&2
    return 1
  fi
  printf 'ssh -i %q -p %s conduit@127.0.0.1\n\n' "$key" "$(cat "$state/port")"
  cat "$config"
}

down() {
  if qemu_control status; then
    qemu_control stop
  fi
  rm -f -- "$pidfile" "$monitor"
}

case "${1:-}" in
  up|down|status|reset)
    mkdir -p -- "$state"
    exec 9>"$state/lock"
    flock 9
    case "$1" in
      up) up ;;
      down) down ;;
      status)
        if qemu_control status; then
          printf 'Running (PID %s, SSH port %s)\n' "$(cat "$pidfile")" "$(cat "$state/port")"
        else
          echo 'Stopped'
        fi ;;
      reset)
        down
        rm -f -- "$disk" "$seed" "$state/known_hosts"
        up ;;
    esac ;;
  ssh) shift; exec ssh -F "$config" conduit-vm "$@" ;;
  *) echo 'Usage: library-vm.sh up|down|status|ssh [cmd…]|reset' >&2; exit 2 ;;
esac
