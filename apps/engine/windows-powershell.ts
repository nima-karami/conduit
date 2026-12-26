/**
 * This process's environment, for a Windows PowerShell child. A module path that came through PowerShell 7
 * or hc keeps it from loading its own commands, such as Get-Acl; without one it works out the right path.
 */
export function powershellEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'),
  );
}
