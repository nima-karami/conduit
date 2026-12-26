// Listener exceptions can include sensitive data. Only the occurrence belongs in diagnostics.
export function reportNetworkFault() {
  process.emitWarning('Engine network operation failed', { code: 'CONDUIT_NETWORK_FAULT' });
}
export function notifyListeners(listeners: ReadonlySet<() => void>, fault = reportNetworkFault) {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      try {
        fault();
      } catch {
        reportNetworkFault();
      }
    }
  }
}
