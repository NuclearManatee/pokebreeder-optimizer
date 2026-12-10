// Pure isomorphic exports for @pokebreeder/core (B02)

export type { GraphRunner, PokedexSeedPayload } from './contracts/seed.js';

export {
  DEFAULT_SETTINGS,
  getBreedingPlanSubMode,
  type AbstainReason,
  type AbilitySpec,
  type ActiveQueryDraft,
  type BreederQueryIR,
  type BreedingPlanSubMode,
  type NatureStat,
  type PolicyOverride,
  type QueryIntent,
  type SessionSettings,
  type SettingsDefaults,
} from './contracts/query-ir.js';

export type {
  ActionSolution,
  BrainTop1Payload,
  BreedingAcquireMethod,
  BreedingHopStep,
  DirectLearnMethod,
  EvolutionEdgeInfo,
  PokemonSnapshot,
  RankedBreedingPlanSolution,
  RankedEggBridgeSolution,
  RankedEvolutionPathSolution,
  RankedSolution,
  SolveResponse,
} from './contracts/solver-types.js';

export type {
  EdgeVisualRole,
  GraphAction,
  GraphEdgeVM,
  GraphNodeBadge,
  GraphNodeVM,
  GraphPathVM,
  GraphScene,
  NodeCapability,
  NodeVisualRole,
  ResultCard,
} from './contracts/graph-vm.js';

export type {
  CatalogItem,
  CatalogKind,
  TerminalControlType,
  TerminalFieldDescriptor,
  TerminalFieldOption,
  TerminalPreset,
  TerminalSection,
} from './contracts/terminal-schema.js';

export type {
  BreederEnginePort,
  EngineErrorCode,
  EngineTurnResult,
  ProgressBus,
  ProgressEvent,
  QueryExecutionTrace,
} from './contracts/engine-port.js';

export {
  CATALOG_ABILITIES,
  CATALOG_COMMIT,
  CATALOG_EGG_GROUPS,
  CATALOG_MOVES,
  CATALOG_NATURES,
  CATALOG_POKEMON,
  type CatalogAbility,
  type CatalogEggGroup,
  type CatalogMove,
  type CatalogNature,
  type CatalogPokemon,
} from './generated/catalog.js';

export {
  DslParseError,
  dbStatToDslStat,
  dslStatToDbStat,
  formatNatureStatLabel,
  getCanonicalEntityName,
  levenshteinDistance,
  normalizeText,
  resolveEntitySlug,
  searchCatalogItems,
  type DslErrorCode,
} from './dsl/entity-resolver.js';

export {
  fnv1a32,
  deriveEffectiveIr,
  getActiveOverrides,
  mergeQueryWithSettings,
  selectAbstainMessage,
  type ConstraintOverridePatch,
} from './dsl/merge-settings.js';

export { parseDsl } from './dsl/parser.js';
export { formatDsl } from './dsl/formatter.js';

export { assertReadOnlyCypher, ReadOnlyCypherError } from './compiler/read-only-guard.js';
export {
  compileQueryToCypher,
  CompilerError,
  type CompiledQueryPlan,
  type CypherStepQuery,
} from './compiler/cypher-compiler.js';

export {
  aggregateChainFriction,
  buildBreedingMoveSortKey,
  buildEggBridgeSortKey,
  buildEvolutionPathSortKey,
  buildHatchBoosterSortKey,
  compareSortKeys,
  computeEdgeFriction,
  donorMethodRank,
  findBestEvolutionChain,
  sumEdgeFriction,
  type SortKey,
} from './solver/ranking.js';

export { rankAndDeduplicate } from './solver/dedup.js';

export {
  buildBrainTop1Payload,
  computeTop1Signature,
  formatLearnDetail,
  generateHexNonce,
  serializeBrainPayload,
  toActionSolution,
} from './solver/brain-payload.js';

export { solveBreederQuery } from './solver/solver.js';

export { TERMINAL_FIELDS, TERMINAL_PRESETS } from './schema/terminal-schema.js';

export { mapSolveToTurnResult } from './ui-mapper/graph-mapper.js';
export { applyGraphAction } from './ui-mapper/apply-action.js';

export {
  createProgressBus,
  maxHopsAdjustmentNote,
  MockBreederEngine,
  type MockEngineOptions,
} from './mock/mock-engine.js';
