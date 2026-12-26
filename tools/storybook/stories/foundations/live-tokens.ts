export function liveTokens(prefixes: readonly string[]): { name: string; value: string }[] {
  const computed = getComputedStyle(document.documentElement);
  const names = new Set<string>();
  function collect(style: CSSStyleDeclaration) {
    for (const name of style) {
      if (name.startsWith('--') && prefixes.some((prefix) => name.startsWith(prefix))) {
        names.add(name);
      }
    }
  }
  collect(computed);
  for (const rule of liveStyleRules()) collect(rule.style);
  return [...names].sort().flatMap((name) => {
    const value = computed.getPropertyValue(name).trim();
    return value ? [{ name, value }] : [];
  });
}

export function* liveStyleRules(): Generator<CSSStyleRule> {
  function* readRules(rules: CSSRuleList): Generator<CSSStyleRule> {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) yield rule;
      if (rule instanceof CSSGroupingRule) yield* readRules(rule.cssRules);
    }
  }
  for (const sheet of document.styleSheets) {
    if (!sheet.href || new URL(sheet.href).origin === location.origin)
      yield* readRules(sheet.cssRules);
  }
}
