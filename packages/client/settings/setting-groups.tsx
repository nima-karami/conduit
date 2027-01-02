import type { ComponentProps, ReactNode } from 'react';
import { Section, SetGroup } from './rows';
import './settings-app.css';

export type SettingRow = {
  name: string;
  focusName?: string;
  words?: readonly string[];
  control: ReactNode;
  status?: ReactNode;
  whole?: boolean;
  className?: string;
};

export type SettingGroup = {
  title: string;
  rows: readonly (SettingRow | false)[];
};

export function SettingControl({ row }: { row: SettingRow }) {
  if (row.whole) return row.control;
  const props: ComponentProps<typeof Section> = {
    title: row.name,
    status: row.status,
    controlClassName: row.className,
    children: row.control,
  };
  return <Section {...props} />;
}

export function SettingGroups({ columns }: { columns: readonly (readonly SettingGroup[])[] }) {
  return (
    <div className="settings-app-columns">
      {columns.map((groups) => (
        <div className="settings-app-column" key={groups[0]?.title}>
          {groups.map(({ title, rows }) => {
            const controls = rows
              .filter((row): row is SettingRow => !!row)
              .map((row) => <SettingControl key={row.name} row={row} />);
            if (!controls.length) return null;
            return title ? (
              <SetGroup key={title} title={title}>
                {controls}
              </SetGroup>
            ) : (
              <div className="settings-app-ungrouped" key={title}>
                {controls}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
