/** Build-time application metadata. Runtime engine values arrive with the B08b handshake. */
export const APP_META = {
  buildLabel: 'B08a · Eyes on MockBreederEngine',
  contractVersion: null as string | null,
  manifestVersion: null as string | null,
  brainModelLabel: 'BRAIN EJECTED',
  relateRuntimeLabel: 'Mock GraphRunner',
} as const;
