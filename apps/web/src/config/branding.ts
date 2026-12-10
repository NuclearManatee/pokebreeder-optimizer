/**
 * Single source of truth for every user-visible brand, legal, and storage string
 * (domain-ui-decoupling §3.2, domain-licensing-and-ip §3.3).
 */

export interface BrandingLink {
  readonly label: string;
  readonly href: string;
}

export const BRANDING = {
  appName: 'PokéBreeder',
  unitName: 'BREEDER UNIT MK-I',
  title: 'PokéBreeder',
  subtitle: 'An Unofficial Offline Breeding-Graph Terminal for Pokémon',
  documentTitle: 'PokéBreeder — An Unofficial Offline Breeding-Graph Terminal for Pokémon',

  nonAffiliation:
    'Unofficial, non-commercial fan project built for educational and hackathon purposes. ' +
    'Pokémon and all related names and trademarks are the property of Nintendo, Creatures Inc., ' +
    'GAME FREAK inc., and The Pokémon Company. This project is not affiliated with, endorsed by, ' +
    'or sponsored by Nintendo, Creatures Inc., GAME FREAK inc., or The Pokémon Company.',

  dataAttribution:
    'Structured game data is sourced from the community-maintained PokéAPI project.',

  // HACKATHON_GO model disclaimers (domain-eval-and-cli §3.3, amended
  // 2026-12-10): mandatory on every model-load surface (B09b). The released
  // Brain Plus checkpoint is undercompliant to the original Go/No-Go gates;
  // the exact failing thresholds are preserved in
  // docs/reports/eval-report-final.json (gate_decision.failed_thresholds).
  modelDisclaimers: {
    sillyBrain:
      'SILLY BRAIN runs the unmodified base model. It may hallucinate: ' +
      'breeding routes or summaries can be incorrect even when they look plausible.',
    brainPlus:
      'BRAIN PLUS is measurably better than SILLY BRAIN on the golden eval, ' +
      'but replies may still be incorrect. Verify critical routes against the graph.',
  },

  localStorageNotice:
    'Local-only storage: your session settings and hardware preferences are saved in this browser ' +
    '(localStorage) and never leave your device. Clearing site data resets them.',

  storage: {
    opfs: 'LOCAL-ONLY · OPFS',
    ram: 'EPHEMERAL RAM STORE',
    opfsTooltip: 'Persistent browser storage (OPFS) is active.',
    ramTooltip: 'No persistent store is active in this build: state lives in memory for this tab only.',
  },

  telemetry: 'MockBreederEngine · @xyflow/react + dagre · 0 network calls during inference',

  footerLinks: [
    { label: 'GitHub Repo', href: 'https://github.com/' },
    { label: 'Relate Hackathon', href: 'https://devpost.com/' },
    { label: 'RelateDB', href: 'https://relatedb.ai/' },
    { label: 'PokéAPI', href: 'https://pokeapi.co/' },
  ] as readonly BrandingLink[],

  diag: {
    title: 'DIAG / STATE LAB',
    contractVersionUnavailable: 'n/a (MockBreederEngine · B08a)',
  },
} as const;
