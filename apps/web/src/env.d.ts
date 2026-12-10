/// <reference types="vite/client" />

/** Inlined by vite.config.ts from contracts/prompts.json at build time. */
declare const __BUILD_CONTRACT_VERSION__: string;
declare const __BUILD_DSL_GBNF_SHA256__: string;

declare module '@relate/relate-wasm/relate_bg.wasm?url' {
  const url: string;
  export default url;
}
