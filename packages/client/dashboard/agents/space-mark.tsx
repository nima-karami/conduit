/** The space's letter. Its name is always printed beside it. */
export function SpaceMark({ name }: { name: string }) {
  const [initial = ''] = name.trim();
  return (
    <span className="space-mark" aria-hidden>
      {initial.toLocaleUpperCase()}
    </span>
  );
}
