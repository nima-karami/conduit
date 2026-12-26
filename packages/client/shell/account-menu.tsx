import type { PersonEntry } from '@conduit/protocol/network/directory';
import type { HumanPresence } from '@conduit/workspace/conduit-mcp/request-types';
import { LogIn, LogOut, Moon, User } from 'lucide-react';
import { type AwayChoice, awayLabel, awayUntil } from '../attention/away-view-model';
import type { MenuEntry } from '../components/context-menu';
import { useMenuButton } from '../components/menu-button';
import { PersonMark } from '../components/person-mark';
import { IconSettings } from '../icons';
import { REQ_STR } from '../requests/request-strings';
import { CHROME_STR } from './chrome-strings';
import './account-menu.css';

const AWAY_CHOICES: readonly AwayChoice[] = ['hour', 'tomorrow9', 'untilBack'];

export function AccountMenu({
  person,
  presence,
  setAway,
  now = Date.now,
  openSettings,
  settingsCombo,
  signIn,
  signOut,
}: {
  /** Null while signed out. */
  person: Pick<PersonEntry, 'id' | 'name'> | null;
  /** Null until the service has said it. */
  presence: Pick<HumanPresence, 'state' | 'until'> | null;
  setAway: (away: boolean, until: string | null) => void;
  now?: () => number;
  /** The picture, for Settings to give the focus back to. */
  openSettings: (opener: HTMLElement | null) => void;
  settingsCombo?: string;
  signIn?: () => void;
  signOut?: () => void;
}) {
  const away = presence?.state === 'away';
  const awayText = presence?.until ? REQ_STR.awayUntil(awayLabel(presence.until)) : CHROME_STR.away;
  const who = person?.name ?? CHROME_STR.you;
  const label = away ? `${who}, ${awayText}` : who;

  const items = (): MenuEntry[] => {
    const at = now();
    const words: Record<AwayChoice, string> = {
      hour: REQ_STR.forOneHour,
      tomorrow9: REQ_STR.untilTomorrow(awayLabel(awayUntil('tomorrow9', at))),
      untilBack: REQ_STR.untilBack,
    };
    const moon = <Moon size={14} aria-hidden />;
    const entries: MenuEntry[] = [];
    if (away)
      entries.push({ label: REQ_STR.back, icon: moon, onClick: () => setAway(false, null) });
    else if (presence)
      entries.push({
        label: CHROME_STR.away,
        icon: moon,
        submenu: () =>
          AWAY_CHOICES.map((choice) => ({
            label: words[choice],
            onClick: () => setAway(true, awayUntil(choice, now())),
          })),
      });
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
        {away && (
          <span className="account__moon">
            <Moon size={9} aria-hidden />
          </span>
        )}
      </button>
      {menu}
    </>
  );
}
