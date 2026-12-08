import type { ActiveQueryDraft } from './query-ir.js';

export type CatalogKind = 'pokemon' | 'move' | 'ability' | 'egg_group' | 'nature';

export interface CatalogItem {
  id: string;
  label: string;
  kind: CatalogKind;
  tags: string[];
  aliases?: readonly string[];
}

export type TerminalControlType =
  | 'entity-single'
  | 'entity-multi'
  | 'boolean-flag'
  | 'enum-select'
  | 'number-range';

export type TerminalSection = 'target' | 'requirements' | 'constraints';

export interface TerminalFieldOption {
  value: string;
  label: string;
}

export interface TerminalFieldDescriptor {
  id: string;
  section: TerminalSection;
  label: string;
  control: TerminalControlType;
  catalog?: CatalogKind;
  options?: TerminalFieldOption[];
  min?: number;
  max?: number;
  required?: boolean;
  defaultValue: unknown;
  description?: string;
  visibleWhen?: (draft: ActiveQueryDraft) => boolean;
  disabledWhen?: (draft: ActiveQueryDraft) => boolean;
}

export interface TerminalPreset {
  id: string;
  label: string;
  description: string;
  ir: ActiveQueryDraft;
}
