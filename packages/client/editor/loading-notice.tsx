import { Bones } from '../motion/loading';

/** Text is coming, so bars stand where its lines will be; the words stay for a screen reader. */
export function LoadingNotice({ label }: { label: string }) {
  return (
    <div className="viewer__notice" role="status">
      <div className="sr-only">{label}</div>
      <Bones />
    </div>
  );
}
