import { components } from 'virtual:conduit-components';
import { Controls, DocsContext, Primary, Stories, Title } from '@storybook/addon-docs/blocks';
import { useContext, useEffect, useState } from 'react';
import type { ComponentEntry } from '../checks/components.mjs';

interface IndexEntry {
  id: string;
  type: 'docs' | 'story';
  importPath: string;
  componentPath?: string;
}

function storyFile(entry: ComponentEntry) {
  const dir = entry.file.slice('webview/'.length, entry.file.lastIndexOf('/') + 1);
  const base = entry.name
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .toLowerCase();
  return `./stories/${dir}${base}.stories.tsx`;
}

function ComponentLinks() {
  const primary = useContext(DocsContext).storyById();
  const [entries, setEntries] = useState<Record<string, IndexEntry>>({});
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    async function readIndex() {
      try {
        const response = await fetch('./index.json', { signal: controller.signal });
        if (!response.ok) throw new Error(`Story index returned ${response.status}`);
        const index: { entries: Record<string, IndexEntry> } = await response.json();
        setEntries(index.entries);
      } catch (error) {
        if (!controller.signal.aborted) setError(String(error));
      }
    }
    void readIndex();
    return () => controller.abort();
  }, []);

  const story = entries[primary.id];
  if (error) return <p role="alert">{error}</p>;
  if (!story) return null;
  const inFile = components.filter((entry) => `../${entry.file}` === story.componentPath);
  const current =
    inFile.find((entry) => storyFile(entry) === story.importPath) ??
    inFile.find((entry) => entry.exported && entry.name === primary.component?.name);
  const usedBy = components.filter((entry) => current?.importedBy.includes(entry.id));
  const privateParts = inFile.filter((entry) => !entry.exported);
  const docs = new Map(
    Object.values(entries)
      .filter((entry) => entry.type === 'docs')
      .map((entry) => [entry.importPath, entry.id]),
  );

  return (
    <>
      <h2>Used by</h2>
      {usedBy.length === 0 ? (
        <p>No components import this component.</p>
      ) : (
        <ul>
          {usedBy.map((entry) => {
            const id = docs.get(storyFile(entry));
            return (
              <li key={entry.id}>
                {id ? (
                  <a href={`?path=/docs/${id}`} target="_top">
                    {entry.name}
                  </a>
                ) : (
                  entry.name
                )}
              </li>
            );
          })}
        </ul>
      )}
      <h2>Private parts</h2>
      {privateParts.length === 0 ? (
        <p>No private components in this file.</p>
      ) : (
        <ul>
          {privateParts.map((entry) => (
            <li key={entry.id}>{entry.name}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export function DocsPage() {
  return (
    <>
      <Title />
      <Primary />
      <Controls />
      <Stories />
      <ComponentLinks />
    </>
  );
}
