import { join } from 'node:path';
export function linux(
  home: string,
  command: string,
  user: string,
  linger: boolean,
  config = join(home, '.config'),
) {
  const name = 'conduit-lite.service';
  const path = join(config, 'systemd/user', name);
  const unitEscape = (value: string) =>
    value.replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return {
    path,
    text: `[Unit]
Description=Conduit Lite
[Service]
Type=oneshot
RemainAfterExit=yes
KillMode=process
Environment="XDG_CONFIG_HOME=${unitEscape(config)}"
ExecStart=:/bin/sh "${unitEscape(command)}" status
[Install]
WantedBy=default.target
`,
    enable: [
      ['systemctl', '--user', 'daemon-reload'],
      ['systemctl', '--user', 'enable', path],
    ],
    disable: [['systemctl', '--user', 'disable', name]],
    query: ['systemctl', '--user', 'is-enabled', name],
    boot: linger ? null : `loginctl enable-linger '${user.replaceAll("'", "'\\''")}'`,
  };
}
