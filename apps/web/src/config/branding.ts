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
