export function ChoiceRow({
  title,
  description,
  autoFocus,
  onClick,
}: {
  title: string;
  description: string;
  autoFocus?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="choice-row" autoFocus={autoFocus} onClick={onClick}>
      <strong>{title}</strong>
      <span>{description}</span>
    </button>
  );
}
