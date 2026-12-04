import { useEffect, useLayoutEffect, useState } from 'react';
import type { AgentCli } from '../../src/conduit-mcp/install-types';
import type { McpNotConnected } from '../../src/conduit-mcp/ui-types';
import type { Session } from '../../src/types';
import { MCP_STR } from '../conduit-mcp-strings';
import { IconClose } from '../icons';
import {
  BANNER_LEDGER,
  type BannerLedger,
  bannerKey,
  shouldOfferBanner,
} from '../mcp-setup-banner-model';
import { useSettings } from '../settings';
import { requestTerminalFocus } from '../terminal-bus';

const S = MCP_STR.install;

export function McpSetupBanner({
  session,
  nc,
  messagingOn,
  onOpenMcpSettings,
  ledger = BANNER_LEDGER,
}: {
  session: Session;
  nc: McpNotConnected | undefined;
  messagingOn: boolean;
  onOpenMcpSettings(cli: AgentCli): void;
  ledger?: BannerLedger;
}) {
  const { settings, update } = useSettings();
  const suggest = settings.mcpInstallSuggest;
  const dismissed = settings.mcpInstallPromptDismissed;
  const [latched, setLatched] = useState<string | null>(null);

  const key = nc ? bannerKey(session.id, nc) : null;
  const otherBannerShowing = !!session.agentScope;
  const offerInput = { nc, messagingOn, suggest, dismissed, otherBannerShowing };
  const seen = key !== null && ledger.has(key);
  const offer = shouldOfferBanner({ ...offerInput, seen });
  const eligible = shouldOfferBanner({ ...offerInput, seen: false });
  const blockedByOther =
    otherBannerShowing && shouldOfferBanner({ ...offerInput, otherBannerShowing: false, seen });
  const cli = nc?.cli;
  const visible = offer || (eligible && key !== null && latched === key);

  useLayoutEffect(() => {
    if (key === null) return;
    if (offer || blockedByOther) ledger.mark(key);
    if (offer) setLatched(key);
  }, [key, offer, blockedByOther, ledger]);

  const [live, setLive] = useState(false);
  useEffect(() => setLive(visible), [visible]);

  if (!visible || cli === undefined) return null;

  const close = () => {
    setLatched(null);
    requestTerminalFocus(session.id);
  };

  return (
    <div className="mcp-banner" role="region" aria-label={S.bannerRegion}>
      <div className="sr-only" role="status" aria-live="polite">
        {live ? S.bannerAnnounce(cli) : ''}
      </div>
      <div className="mcp-banner__msg">{S.bannerBody(cli)}</div>
      <div className="mcp-banner__actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          onClick={() => onOpenMcpSettings(cli)}
        >
          {S.bannerInstall(cli)}
        </button>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => {
            update({ mcpInstallPromptDismissed: { ...dismissed, [cli]: true } });
            close();
          }}
        >
          {S.bannerDismiss}
        </button>
        <button
          type="button"
          className="mcp-banner__close"
          aria-label={S.bannerClose}
          title={S.bannerClose}
          onClick={close}
        >
          <IconClose size={12} />
        </button>
      </div>
    </div>
  );
}
