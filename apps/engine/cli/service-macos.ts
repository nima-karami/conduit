import { join } from 'node:path';
export const escapeXml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function macos(home: string, command: string, user: string, uid: number, config?: string) {
  const label = 'com.nimakarami.conduit-lite';
  const path = join(home, 'Library/LaunchAgents', `${label}.plist`);
  const target = `/Library/LaunchDaemons/${label}.plist`;
  const plist = (daemon: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escapeXml(command)}</string><string>status</string></array>
<key>RunAtLoad</key><true/>
<key>AbandonProcessGroup</key><true/>
${daemon ? `<key>UserName</key><string>${escapeXml(user)}</string>` : ''}
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>${escapeXml(home)}</string>
${config ? `<key>XDG_CONFIG_HOME</key><string>${escapeXml(config)}</string>` : ''}
</dict>
</dict></plist>`;
  const text = plist(false);
  const daemon = plist(true).replaceAll('\n', '');
  const domain = `gui/${uid}`;
  return {
    path,
    text,
    enable: [['launchctl', 'bootstrap', domain, path]],
    disable: [['launchctl', 'bootout', `${domain}/${label}`]],
    query: ['launchctl', 'print', `${domain}/${label}`],
    boot: `printf '%s' '${daemon.replaceAll("'", "'\\''")}' | sudo tee ${target} >/dev/null && sudo launchctl bootstrap system ${target}`,
    daemon: {
      path: target,
      text: daemon,
      owner: `<key>UserName</key><string>${escapeXml(user)}</string>`,
      remove: `sudo launchctl bootout system ${target} && sudo rm ${target}`,
    },
  };
}
