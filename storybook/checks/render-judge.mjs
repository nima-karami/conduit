function errorMessage(text) {
  const [summary, ...stack] = text.split('\n');
  if (stack[0]?.trimStart().startsWith('at ')) {
    return summary.replace(/^[A-Za-z]*Error: /, '');
  }
  return text;
}

export function judgeVisit(visit) {
  const errors = new Set([...visit.consoleErrors.map(errorMessage), ...visit.pageErrors]);
  for (const { kind, name } of visit.faults) {
    errors.delete(`[story host] unhandled ${kind}: ${name}`);
  }
  const problems = [];
  for (const expected of new Set(visit.expectedErrors)) {
    if (!errors.delete(expected)) problems.push(`expected error did not occur: ${expected}`);
  }
  problems.push(...errors);
  if (visit.storyError) problems.push(visit.storyError);
  else if (!visit.ready) problems.push('story never became ready');
  problems.push(...visit.faults.map(({ kind, name }) => `unhandled host ${kind}: ${name}`));
  problems.push(...visit.foreignRequests.map((url) => `blocked foreign request: ${url}`));
  const detail = [...new Set(problems)].join('; ').replace(/\s*\r?\n\s*/g, ' ');
  return detail ? [`${visit.id} [${visit.theme}] ${detail}`] : [];
}

export function storiesToVisit({ stories, preview, changed, all }) {
  const files = new Set(changed);
  const visitAll = all || preview.some((file) => files.has(file));
  return Object.keys(stories)
    .filter((file) => visitAll || files.has(file) || stories[file].some((dep) => files.has(dep)))
    .sort();
}
