import type { PersonEntry } from '@conduit/protocol/network/directory';
import { LogIn, LogOut, User } from 'lucide-react';
import type { MenuEntry } from '../components/context-menu';
import { useMenuButton } from '../components/menu-button';
import { PersonMark } from '../components/person-mark';
import { IconSettings } from '../icons';
import { CHROME_STR } from './chrome-strings';
import './account-menu.css';

export function AccountMenu({
  person,
  openSettings,
  settingsCombo,
  signIn,
  signOut,
}: {
  /** Null while signed out. */
  person: Pick<PersonEntry, 'id' | 'name'> | null;
  /** The picture, for Settings to give the focus back to. */
  openSettings: (opener: HTMLElement | null) => void;
  settingsCombo?: string;
  signIn?: () => void;
  signOut?: () => void;
}) {
  const label = person?.name ?? CHROME_STR.you;

  const items = (): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    entries.push({
      label: CHROME_STR.settingsItem,
      title: CHROME_STR.settingsTip(settingsCombo),
      icon: <IconSettings size={14} />,
      onClick: () => openSettings(trigger.current),
    });
    const account = person ? signOut : signIn;
    if (account)
      entries.push({
        label: person ? CHROME_STR.signOut : CHROME_STR.signIn,
        icon: person ? <LogOut size={14} aria-hidden /> : <LogIn size={14} aria-hidden />,
        separatorBefore: true,
        onClick: () => {
          // The item that was clicked goes with the menu, and Sign out's dialog returns the focus
          // to wherever it is now.
          trigger.current?.focus();
          account();
        },
      });
    return entries;
  };

  const { trigger, pressed, menu } = useMenuButton(items, 'account');

  return (
    <>
      <button {...pressed} type="button" className="account" title={label} aria-label={label}>
        {person ? (
          <PersonMark person={person} decorative />
        ) : (
          <span className="account__blank">
            <User size={14} aria-hidden />
          </span>
        )}
      </button>
      {menu}
    </>
  );
}
