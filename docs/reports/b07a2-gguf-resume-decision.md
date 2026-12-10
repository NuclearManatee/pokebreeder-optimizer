# B07a2 GGUF Resume Mechanism Decision

**Spike result:** `@wllama/wllama` v4.0 `CacheManager` does **not** expose `.part` byte offsets or HTTP `If-Range` resume to callers. Its `download()` resumes internally and only surfaces `getSize()`/`getMetadata().contiguous` after the fact; there is no public `.part` file handle or ETag-aware range request API.

**Decision:** Use the `opfsStreamer.ts` fallback path for GGUF streaming. Stream GGUFs via explicit `Range: 206` + `If-Range: ETag` into `<filename>.part`, verify size + GGUF magic (`0x47475546`) + streaming SHA-256, promote to `.ready`, then pass the verified OPFS `File`/`Blob` to `wllama.loadModel([file])`. Stale-hash GC runs before streaming on model switch.

**Consequences:** `wllama.worker.ts` calls `cacheManager.clear()` only for `clearAllCache()`; primary download/resume is owned by the opfsStreamer path. B09a/B09b and ui-design-system assertions should treat GGUF as OPFS `.part -> .ready` with Range 206 resume.