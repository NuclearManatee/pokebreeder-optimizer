import type { ProgressEvent } from '@pokebreeder/core';

export interface BrainWllamaConfig {
  n_ctx: number;
  n_batch: number;
  n_threads: number;
  kvCacheType: 'f16' | 'q8_0';
}

export interface BrainLoadParams {
  modelUrl: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  config: BrainWllamaConfig;
  parallelDownloads?: number;
  grammar?: string;
}

export interface BrainDownloadParams {
  modelUrl: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
  config: BrainWllamaConfig;
}

export type MainToBrainWorker =
  | { type: 'load'; params: BrainLoadParams }
  | { type: 'download'; params: BrainDownloadParams }
  | {
      type: 'infer';
      id: number;
      /** Chat system message (Task A/B system prompts from contracts/prompts.json). */
      system?: string;
      prompt: string;
      grammar?: string;
      max_tokens?: number;
      temperature?: number;
      repeat_penalty?: number;
      /** When true the worker emits { type: 'token' } chunks before { type: 'done' }. */
      stream?: boolean;
    }
  | { type: 'abort'; id?: number }
  | { type: 'pause' }
  | { type: 'clearCache' }
  | { type: 'close' };

export type BrainWorkerToMain =
  | { type: 'progress'; event: ProgressEvent }
  | { type: 'loaded'; ok: boolean; error?: string }
  | { type: 'token'; id: number; text: string }
  | { type: 'done'; id: number; text: string }
  | { type: 'error'; id?: number; code: string; message: string }
  | { type: 'cleared' }
  | { type: 'closed' }
  | { type: 'sentinel'; state: 'loading' | 'ready' | 'crashed' };

export interface BrainWorkerScope {
  postMessage(message: BrainWorkerToMain): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<MainToBrainWorker>) => void): void;
}