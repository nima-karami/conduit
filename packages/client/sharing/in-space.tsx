import { BookOpen as IconBook, Eye as IconEye, File as IconFile } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readSpaceLibrary, type SpaceItem } from '../dashboard/agents/space-library';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { ResourceGlyph } from './resource-glyph';
import { SHARING_STR as STR } from './sharing-strings';

/** Everything the people of a space see in it: who shares one, or invites into it, is told here. */
export function InSpace({ space }: { space: { id: string; network: string } }) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const [items, setItems] = useState<readonly SpaceItem[] | null | undefined>();
  const { id, network } = space;
  useEffect(() => {
    const abort = new AbortController();
    void readSpaceLibrary(cloud, { id, network }, abort.signal).then((read) => {
      if (!abort.signal.aborted) setItems(read);
    });
    return () => abort.abort();
  }, [cloud, id, network]);
  const agents = (directory?.sessions ?? []).filter(
    (entry) => entry.space === id && entry.state !== 'ended',
  );
  return (
    <div>
      <ul className="sharing__rows">
        {agents.map(({ machine, session, title, harness }) => (
          <li key={`${machine} ${session}`}>
            <ResourceGlyph
              of={{ on: { kind: 'session', machine, session }, name: title, owner: '', harness }}
            />
            <bdi>{title}</bdi>
          </li>
        ))}
        {items?.map((item) => (
          <li key={item.path} title={item.path}>
            {item.kind === 'skill' ? (
              <IconBook size={15} aria-hidden />
            ) : (
              <IconFile size={15} aria-hidden />
            )}
            <bdi>{item.name}</bdi>
          </li>
        ))}
      </ul>
      {items === null && <p className="sharing__why">{STR.libraryFailed}</p>}
      <p className="sharing__later">
        <IconEye size={14} aria-hidden />
        {STR.spaceLater}
      </p>
    </div>
  );
}
