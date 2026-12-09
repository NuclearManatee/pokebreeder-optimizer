import { useState, type ReactNode } from 'react';

import { BRANDING } from '../../config/branding';
import { useSession } from '../../state/sessionStore';
import { Modal } from './Modal';

const TITLE_ID = 'licenses-modal-title';

/** Rich footer nameplate: telemetry, external links, legal copy and cache reset. */
export function FooterDisclaimer() {
  const session = useSession();
  const [licensesOpen, setLicensesOpen] = useState(false);

  const footer: ReactNode = (
    <button
      type="button"
      onClick={() => setLicensesOpen(false)}
      className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-surface px-3 font-mono text-xs font-bold text-ink-light hover:brightness-110"
    >
      [ CLOSE ]
    </button>
  );

  return (
    <footer className="border-t-2 border-ink-border bg-chassis-surface px-4 py-3 font-mono text-[11px] text-ink-muted">
      <div className="flex flex-wrap justify-between gap-2">
        <span>{BRANDING.telemetry}</span>
        <span>COOP: same-origin · COEP: require-corp · Self-hosted Fonts</span>
      </div>

      <nav aria-label="External project links" className="mt-2 flex flex-wrap gap-2">
        {BRANDING.footerLinks.map((link) => (
          <a
            key={link.href}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 py-2 text-ink-light hover:brightness-110"
          >
            {link.label}
          </a>
        ))}
        <button
          type="button"
          onClick={() => setLicensesOpen(true)}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 py-2 font-bold text-ink-light hover:brightness-110"
        >
          [ Licenses &amp; Notices ]
        </button>
        <button
          type="button"
          onClick={() => void session.clearAllCache()}
          className="min-h-11 rounded-sm border-2 border-ink-border bg-chassis-bg px-2 py-2 font-bold text-ink-light hover:brightness-110"
        >
          [ Clear OPFS ]
        </button>
      </nav>

      <p className="mt-2 leading-relaxed">{BRANDING.nonAffiliation}</p>
      <p className="mt-1 leading-relaxed">{BRANDING.dataAttribution}</p>

      <Modal open={licensesOpen} titleId={TITLE_ID} onClose={() => setLicensesOpen(false)} footer={footer}>
        <h2 id={TITLE_ID} className="font-display text-base font-bold tracking-[0.12em] text-deck-cyan uppercase">
          Licenses &amp; Notices
        </h2>
        <p className="mt-3 font-mono text-xs text-ink-light">{BRANDING.nonAffiliation}</p>
        <p className="mt-2 font-mono text-xs text-ink-muted">{BRANDING.dataAttribution}</p>
        <p className="mt-2 font-mono text-xs text-ink-muted">
          THIRD_PARTY_NOTICES.md lists the MIT / Apache-2.0 licenses and SIL OFL 1.1 self-hosted fonts used by this build. No protected Pokémon sprites, artwork, audio, or flavor text are bundled.
        </p>
      </Modal>
    </footer>
  );
}
