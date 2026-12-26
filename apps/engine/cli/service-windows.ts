import { join } from 'node:path';
import { escapeXml } from './service-macos';
export function windows(home: string, command: string, user: string) {
  const name = `Conduit Lite ${user.replaceAll('\\', '-')}`;
  const path = join(home, '.conduit-lite', 'login.xml');
  const quote = (s: string) => `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
  // Pass the launcher through one environment expansion so cmd does not
  // interpret percent pairs inside the path a second time.
  const literal = command.split('%').map(quote).join('+[char]37+');
  const args = `-NoProfile -NonInteractive -Command "$env:CONDUIT_LITE_LAUNCHER=${literal}; $q=[char]34; $p=[char]37; $cmd=$q+$q+$p+'CONDUIT_LITE_LAUNCHER'+$p+$q+' status'+$q; $proc=Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /v:off /s /c '+$cmd) -NoNewWindow -Wait -PassThru; exit $proc.ExitCode"`;
  const text = `\ufeff<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<Triggers><LogonTrigger><UserId>${escapeXml(user)}</UserId></LogonTrigger></Triggers>
<Principals><Principal id="User"><UserId>${escapeXml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries></Settings>
<Actions Context="User"><Exec><Command>powershell.exe</Command><Arguments>${escapeXml(args)}</Arguments></Exec></Actions>
</Task>`;
  return {
    path,
    text,
    // schtasks takes a file with a byte order mark only as UTF-16.
    encoding: 'utf16le' as const,
    enable: [['schtasks.exe', '/Create', '/TN', name, '/XML', path, '/F']],
    disable: [['schtasks.exe', '/Delete', '/TN', name, '/F']],
    query: ['schtasks.exe', '/Query', '/TN', name],
    boot: `Register-ScheduledTask -TaskName ${quote(name)} -Action (New-ScheduledTaskAction -Execute powershell.exe -Argument ${quote(args)}) -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal (New-ScheduledTaskPrincipal -UserId ${quote(user)} -LogonType S4U -RunLevel Limited) -Force`,
  };
}
