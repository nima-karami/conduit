import './named-path.css';

/** A file by its name, then only as much of its folder as tells it apart. `name` is one of the
 *  path's own parts. */
export function NamedPath({ path, name }: { path: string; name?: string }) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const own = name ?? parts.at(-1) ?? path;
  const folders = parts.slice(0, parts.lastIndexOf(own));
  const near = folders.length > 2 ? ['…', ...folders.slice(-2)] : folders;
  return (
    <span className="named-path" title={path}>
      <span>{own}</span>
      {near.length > 0 && <span>{near.join('/')}</span>}
    </span>
  );
}
