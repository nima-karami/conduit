export function liveTokens(prefixes: readonly string[]): { name: string; value: string }[] {
  const names = new Set<string>();
  function readRules(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        for (const name of rule.style) {
          if (name.startsWith('--') && prefixes.some((prefix) => name.startsWith(prefix))) {
            names.add(name);
          }
        }
      }
      if (rule instanceof CSSGroupingRule) readRules(rule.cssRules);
    }
  }

  for (const sheet of document.styleSheets) {
    if (!sheet.href || new URL(sheet.href).origin === location.origin) readRules(sheet.cssRules);
  }
  const computed = getComputedStyle(document.documentElement);
  return [...names].sort().flatMap((name) => {
    const value = computed.getPropertyValue(name).trim();
    return value ? [{ name, value }] : [];
  });
}
