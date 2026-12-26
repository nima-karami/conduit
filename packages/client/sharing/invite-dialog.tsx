import type { Level, Role } from '@conduit/protocol/network/access';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import { Fragment, useRef, useState } from 'react';
import { MenuButton } from '../components/menu-button';
import { SelectField } from '../components/select-field';
import { IconCheck, IconClose, IconCopy, IconPlus } from '../icons';
import { problem } from '../pages/entry-page';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { isBelow, levelsOf, type Named, resourceKey, roleIn, shareables, within } from './access';
import { edited, useRoles } from './cloud-values';
import { ConfirmControl } from './confirm-control';
import { FormDialog, useCloseTo } from './form-dialog';
import { InSpace } from './in-space';
import { ResourceGlyph } from './resource-glyph';
import { SHARING_STR, INVITE_STR as STR } from './sharing-strings';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
interface Chosen {
  readonly what: Named;
  readonly level: Level;
}

/** The highest level up to `wanted` that this role and this thing allow. */
const capped = ({ what, level }: Chosen, role: Role | undefined): Level =>
  levelsOf(what.on).findLast(
    (one) => within(one, level) && (!role || within(one, role.maxLevel)),
  ) ?? 'view';

export function InviteDialog({ network, onClose: onClosed }: { network: string; onClose(): void }) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const loaded = useRoles();
  const [email, setEmail] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [chosen, setChosen] = useState<readonly Chosen[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<'send' | 'link' | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** The invite last asked for. Asking for the same one again, after no answer, must not make a second. */
  const sent = useRef<{ what: string; id: string } | null>(null);
  const onClose = useCloseTo(onClosed);

  const roles = loaded.value?.get(network) ?? [];
  const me = directory?.people.find(({ id }) => id === directory.me);
  const mine = roles.find(({ id }) => id === roleIn(me, network));
  const below = roles.filter((role) => isBelow(role, mine));
  const role =
    below.find(({ id }) => id === picked) ??
    below.find(({ builtIn, permissions }) => builtIn && permissions.length === 0) ??
    below[0];
  const shares = chosen.map((one) => ({ ...one, level: capped(one, role) }));
  const more = directory
    ? shareables(directory, network).filter(
        ({ on }) => !chosen.some(({ what }) => resourceKey(what.on) === resourceKey(on)),
      )
    : [];
  const address = email.trim();

  const failed = (why: NetworkErrorCode) => setError(problem(why, { limit: STR.tooMany }));
  async function make(to: string | null) {
    if (!role) return null;
    setBusy(true);
    setError(null);
    const wanted = {
      role: role.id,
      email: to,
      shares: shares.map(({ what, level }) => ({ on: what.on, level, agentsToo: false })),
    };
    const what = JSON.stringify(wanted);
    if (sent.current?.what !== what) sent.current = { what, id: crypto.randomUUID() };
    const answer = await cloud.call('POST networks/:id/invites', {
      params: { id: network },
      body: { ...wanted, id: sent.current.id },
    });
    setBusy(false);
    if (!answer.ok) {
      // That one was used or cancelled meanwhile, so the next is a new one.
      if (answer.error === 'expired') sent.current = null;
      failed(answer.error);
      return null;
    }
    edited();
    return answer.value;
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  async function makeLink(): Promise<NetworkResult<unknown>> {
    const made = await make(address === '' ? null : address);
    if (made) {
      setLink(made.url);
      void copy(made.url);
    }
    return { ok: true, value: null };
  }
  async function send(): Promise<NetworkResult<unknown>> {
    const made = await make(address);
    if (made?.mailed) onClose();
    else if (made) {
      setLink(made.url);
      setError(STR.notMailed);
    }
    return { ok: true, value: null };
  }

  const strong = shares.filter(({ level }) => level !== 'view');
  if (warning)
    return (
      <ConfirmControl
        people={[address]}
        given={strong.map(({ what }) => what)}
        run={warning === 'send' ? send : makeLink}
        onClose={() => setWarning(null)}
      />
    );
  if (link)
    return (
      <FormDialog
        title={STR.title}
        action={STR.done}
        ready
        busy={false}
        error={error}
        onSubmit={onClose}
        onClose={onClose}
      >
        <div className="sharing__link">
          <input
            className="ns-input"
            readOnly
            aria-label={STR.link}
            value={link}
            onFocus={(e) => e.target.select()}
          />
          <button
            type="button"
            className="iconbtn"
            aria-label={copied ? STR.copied : STR.copyLink}
            title={copied ? STR.copied : STR.copyLink}
            onClick={() => void copy(link)}
          >
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </button>
        </div>
      </FormDialog>
    );
  return (
    <FormDialog
      title={STR.title}
      action={STR.send}
      ready={EMAIL.test(address) && role !== undefined}
      busy={busy}
      error={error ?? (loaded.error && problem(loaded.error))}
      start={
        <button
          type="button"
          className="btn btn--ghost sharing__copy"
          disabled={busy || !role || (address !== '' && !EMAIL.test(address))}
          onClick={() =>
            // Without an address the inviter confirms whoever uses it, and is asked then.
            address !== '' && strong.length > 0 ? setWarning('link') : void makeLink()
          }
        >
          <IconCopy size={14} />
          {STR.copyLink}
        </button>
      }
      onSubmit={() => (strong.length > 0 ? setWarning('send') : void send())}
      onClose={onClose}
    >
      <label className="ns__section">
        <span className="ns__label">{STR.email}</span>
        <input
          autoFocus
          className="ns-input sharing__input"
          type="email"
          aria-label={STR.email}
          maxLength={320}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <div className="ns__section">
        <span className="ns__label">{STR.role}</span>
        <SelectField
          ariaLabel={STR.role}
          value={role?.id ?? ''}
          options={below.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={setPicked}
        />
      </div>
      <div className="ns__section">
        <span className="ns__label">{STR.share}</span>
        {shares.length > 0 && (
          <ul className="sharing__rows sharing__shares">
            {shares.map(({ what, level }) => (
              <Fragment key={resourceKey(what.on)}>
                <li>
                  <ResourceGlyph of={what} />
                  <bdi title={what.name}>{what.name}</bdi>
                  <SelectField
                    ariaLabel={STR.levelOf(what.name)}
                    value={level}
                    options={levelsOf(what.on).map((one) => {
                      const refused = role !== undefined && !within(one, role.maxLevel);
                      return {
                        value: one,
                        label: SHARING_STR.level[one],
                        disabled: refused,
                        detail: refused ? SHARING_STR.roleTooHigh(role) : undefined,
                      };
                    })}
                    onChange={(next) =>
                      setChosen(
                        chosen.map((one) =>
                          one.what.on === what.on ? { ...one, level: next as Level } : one,
                        ),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="iconbtn"
                    aria-label={STR.remove(what.name)}
                    title={STR.remove(what.name)}
                    onClick={() => setChosen(chosen.filter((one) => one.what.on !== what.on))}
                  >
                    <IconClose size={14} />
                  </button>
                </li>
                {what.on.kind === 'space' && (
                  <li className="sharing__inside">
                    <InSpace space={{ id: what.on.id, network }} />
                  </li>
                )}
              </Fragment>
            ))}
          </ul>
        )}
        <span>
          <MenuButton
            label={STR.add}
            icon={<IconPlus size={15} />}
            items={
              more.length > 0
                ? more.map((what) => ({
                    key: resourceKey(what.on),
                    label: what.name,
                    icon: <ResourceGlyph of={what} />,
                    wrapLabel: true,
                    onClick: () => setChosen([...chosen, { what, level: 'view' }]),
                  }))
                : [{ label: STR.nothingToShare, disabled: true, onClick: () => {} }]
            }
          />
        </span>
      </div>
    </FormDialog>
  );
}
