import { describe, expect, it } from 'vitest';

import { purgeStaleGgufFiles } from './opfsStreamer';

function fakeDir(files: string[]) {
  const remaining = [...files];
  const removed: string[] = [];
  const handle = {
    async *[Symbol.asyncIterator]() {
      for (const name of remaining) {
        yield [name, { kind: 'file' }] as [string, { kind: string }];
      }
    },
    removeEntry: async (name: string) => {
      removed.push(name);
      const i = remaining.indexOf(name);
      if (i >= 0) remaining.splice(i, 1);
    },
  };
  return { handle: handle as unknown as FileSystemDirectoryHandle, removed, remaining };
}

describe('purgeStaleGgufFiles', () => {
  it('removes stale gguf and .part files but keeps the active target', async () => {
    const { handle, removed, remaining } = fakeDir([
      'silly-aaaaaaaaaaaa.gguf',
      'silly-aaaaaaaaaaaa.gguf.part',
      'brain-bbbbbbbbbbbb.gguf',
      'brain-bbbbbbbbbbbb.gguf.part',
      'unrelated.txt',
    ]);
    await purgeStaleGgufFiles(handle, 'brain-bbbbbbbbbbbb.gguf');
    expect(removed.sort()).toEqual(['silly-aaaaaaaaaaaa.gguf', 'silly-aaaaaaaaaaaa.gguf.part']);
    expect(remaining.sort()).toEqual([
      'brain-bbbbbbbbbbbb.gguf',
      'brain-bbbbbbbbbbbb.gguf.part',
      'unrelated.txt',
    ]);
  });

  it('is a no-op when the directory is empty', async () => {
    const { handle, removed } = fakeDir([]);
    await purgeStaleGgufFiles(handle, 'target.gguf');
    expect(removed).toEqual([]);
  });
});