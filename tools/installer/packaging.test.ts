import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('registers conduit links on Mac, Linux and Windows and cleans up its own association', () => {
  const read = (file: string) => readFileSync(`apps/desktop/packaging/${file}`, 'utf8');
  const config = JSON.parse(read('electron-builder.json'));
  expect(config.mac.protocols).toContainEqual(expect.objectContaining({ schemes: ['conduit'] }));
  expect(config.deb.fpm).toContain(
    'apps/desktop/packaging/linux/conduit-url.desktop=/usr/share/applications/conduit-url.desktop',
  );
  expect(read('linux/conduit-url.desktop')).toContain('Exec=/usr/bin/conduit %u');
  expect(read('linux/conduit-url.desktop')).toContain('MimeType=x-scheme-handler/conduit;');
  // AppImageTarget adds %U itself. Supplying it again delivers the sign-in link twice.
  expect(config.appImage.executableArgs ?? []).not.toContain('%U');
  expect(config.appImage.mimeTypes).toContain('x-scheme-handler/conduit');
  const installer = read('installer.nsh');
  expect(installer).toContain('conduit-protocol.nsh');
  expect(installer).toContain('!insertmacro RegisterConduitProtocol');
  expect(installer).toContain('!insertmacro UnregisterConduitProtocol');
  const nsis = read('conduit-protocol.nsh');
  expect(nsis).toContain('shell\\open\\command');
  expect(nsis).toContain('"%1"');
  expect(nsis).toContain('ReadRegStr');
  expect(nsis).toContain('"URL Protocol"');
  expect(nsis).toContain('DeleteRegKey HKCU "Software\\Classes\\conduit"');
});
it('requires the PowerShell digest check before extracting with Windows tar', () => {
  const ps = readFileSync('tools/installer/install.ps1', 'utf8');
  expect(ps).toContain('$stream = [IO.File]::OpenRead($bundle)');
  const verify = ps.indexOf('if ($hash -ne $Digest) { throw');
  expect(verify).toBeGreaterThan(0);
  expect(ps.indexOf('System32\\tar.exe')).toBeGreaterThan(verify);
});
it('registers only unclaimed or owned handlers, and waits for the cancellable step before uninstall', () => {
  const macros = readFileSync('apps/desktop/packaging/conduit-protocol.nsh', 'utf8');
  const remove = macros.split('!macro UnregisterConduitProtocol')[1];
  expect(remove).toMatch(/\$\{If\} \$R7 == '"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" "%1"'/);
  expect(remove.indexOf('DeleteRegKey')).toBeGreaterThan(remove.indexOf('{If}'));
  expect(remove.indexOf('DeleteRegKey')).toBeLessThan(remove.indexOf('{EndIf}'));
  const add = macros.split('!macro RegisterConduitProtocol')[1].split('!macroend')[0];
  expect(add).toContain('ReadRegStr $R7');
  expect(add.indexOf('{If}')).toBeGreaterThan(0);
  expect(add.indexOf('WriteRegStr')).toBeGreaterThan(add.indexOf('{If}'));
  const uninstall = readFileSync('apps/desktop/packaging/installer.nsh', 'utf8').split(
    '!macro customUnInstall',
  )[1];
  expect(uninstall.indexOf('!insertmacro UnregisterConduitProtocol')).toBeGreaterThan(
    uninstall.indexOf('!insertmacro ConduitStopAgents'),
  );
});
