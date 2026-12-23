// Faults in the actual shipped JS. Keep each group small and exercise the
// same deterministic schedules in the clean and mutated child processes.
const lifetime = ['properties/asset-lifetime']
const delivery = ['properties/asset-delivery']
const handoff = ['properties/asset-handoff']
const bitmaps = ['tests/asset-bitmaps']
const worker = ['properties/asset-workers', 'tests/asset-reentry']
export const assetMutations = [
  [
    'dist/runtime.js',
    ['tests/handoff'],
    [['drop-closed-check', 'if (closed || signal?.aborted)\n                    return idle;', '']],
  ],
  [
    'dist/asset-processors.js',
    bitmaps,
    [['drop-bitmap-ownership', 'id, ok: true, value, bitmaps', 'id, ok: true, value']],
  ],
  [
    'dist/asset-pool.js',
    bitmaps,
    [
      ['forget-compound-result', 'rememberBitmaps(data?.value, data?.bitmaps);', 'void data;'],
      ['leak-late-compound', 'retire(data?.value);', 'void data;'],
    ],
  ],
  [
    'dist/asset-bitmaps.js',
    bitmaps,
    [
      [
        'retire-first-bitmap-only',
        'compounds.set(value, bitmaps);',
        'compounds.set(value, bitmaps.slice(0, 1));',
      ],
    ],
  ],
  [
    'spike/loader.mjs',
    ['properties/asset-loader'],
    [
      ['preload-too-early', 'time < target.start - preloadMs', 'false'],
      ['drop-optional-error', 'onError(error, slot.key)', 'void error'],
      ['hold-cancelled-candidate', 'slot.pending?.view.dispose()', 'void slot.pending'],
      ['leak-rejected-prepare', 'lease.release()\n        reportFailure', 'reportFailure'],
      ['ignore-activation-veto', 'canActivate(key, pending.target.plan, time) === true', 'true'],
      ['keep-expired-fallback', 'live(active?.target, time)', 'true'],
      ['forget-vetoed-candidate', 'if (!ready || allow) batch.delete(slot)', 'batch.delete(slot)'],
      [
        'forget-demand-on-withdrawal',
        'if (!slot.wanted) watched.delete(key)',
        'if (!slot.wanted) { watched.delete(key); roots.delete(key) }',
      ],
      ['release-before-retirement', 'await retire?.(handle)', 'void retire?.(handle)'],
    ],
  ],
  [
    'dist/pool.js',
    lifetime,
    [
      ['lose-shared-borrow', 'existing.owners++;', 'void existing.owners;'],
      ['never-abort-loader', 'entry.controller.abort();', 'void entry.controller;'],
      ['drop-late-cleanup', 'return retire(value);', 'return;'],
      ['leak-active-value', 'retire(entry.value);', 'void entry.value;'],
      [
        'stale-rejection-evicts-current',
        'if (cache.get(entry.revision) === entry)\n                cache.delete(entry.revision);',
        'cache.delete(entry.revision);',
      ],
      ['skip-cleanup-fence', 'await source.dispose(value);', 'void source.dispose(value).catch(() => {});'],
      ['hide-cleanup-error', 'if (failures.length)', 'if (false)'],
    ],
  ],
  [
    'dist/runtime.js',
    lifetime,
    [
      ['confirm-cancelled-ticket', 'resolve(false);', 'resolve(true);'],
      [
        'override-swap-veto',
        'canSwap(slot.change, slot.current.value, slot.next?.entry.value) === true',
        'true',
      ],
      ['abandon-failed-ticket', 'reject(outcome.error);', 'resolve(false);'],
    ],
  ],
  [
    'spike/objects.mjs',
    delivery,
    [
      ['trust-asset-size', '(await fingerprint(bytes)) !== slot.hash', 'false'],
      ['reuse-reader-buffer', 'copy ? new Uint8Array(source) : source', 'source'],
      [
        'continue-abandoned-read',
        'else if (slot.read) slot.controller.abort()',
        'else if (slot.read) void 0',
      ],
      ['retain-released-bytes', 'blobs.clear()', 'void blobs'],
      ['forget-fetch-context', 'asset: slot.hash', 'asset: undefined'],
      ['release-without-eviction', 'cache.delete(slot.hash)', 'void slot.hash'],
      ['read-even-after-eviction', 'signal.throwIfAborted()\n      const source', 'const source'],
      ['drop-object-size-hint', '{ signal, size: slot.size }', '{ signal }'],
    ],
  ],
  [
    'spike/objects.mjs',
    handoff,
    [
      ['publish-cancelled-bytes', 'signal?.throwIfAborted()\n      for (const', 'for (const'],
      ['retain-owner-after-acquire', "signal?.removeEventListener('abort', abort)", 'void signal'],
    ],
  ],
  [
    'dist/retry.js',
    [...delivery, 'tests/asset-reentry'],
    [
      ['retry-permanent-failures', '|| !shouldRetry(error)', ''],
      ['retry-terminal-http-error', "(error.reason === 'integrity' || error.reason === 'budget')", 'false'],
      ['extra-read-after-cap', 'attempt >= maxAttempts', 'attempt > maxAttempts'],
      ['discard-external-cancellation', 'AbortSignal.any([signal, timeout.signal])', 'timeout.signal'],
      ['return-after-deadline', 'check();\n                return value;', 'return value;'],
      ['keep-deadline-after-success', 'clearTimeout(timer);', 'void timer;'],
      ['unbounded-retry-delay', 'Math.min(2000, 100 * 2 ** (attempt - 1))', '100 * 2 ** (attempt - 1)'],
      ['retry-without-jitter', 'Math.floor(cap * (0.5 + Math.random() * 0.5))', 'cap'],
      ['retry-before-delay', 'setTimeout(resolve, delayMs)', 'setTimeout(resolve, 0)'],
      ['retry-after-delay', 'setTimeout(resolve, delayMs)', 'setTimeout(resolve, delayMs + 1)'],
      ['collapse-jitter', 'Math.random() * 0.5', '0'],
      ['retain-delivery-listener', "abort.removeEventListener('abort', cancel);", 'void cancel;'],
      ['retry-abort-http', "if ('name' in error && error.name === 'AbortError')", 'if (false)'],
      ['drop-clock-failure-check', 'catch (error) {\n                check();', 'catch (error) {'],
      ['let-progress-throw', 'catch {', 'catch (error) { throw error;'],
      ['wait-for-progress', 'void Promise.resolve(onProgress(', 'await Promise.resolve(onProgress('],
    ],
  ],
  [
    'dist/asset-stage.js',
    handoff,
    [
      ['accept-empty-decode', 'if (value === undefined)', 'if (false)'],
      ['accept-cancelled-stage', 'signal.throwIfAborted();\n            return', 'return'],
      ['drop-stage-abort-cleanup', "signal.removeEventListener('abort', abort);", 'void signal;'],
      ['reject-json-null', 'if (value === undefined)', 'if (value == null)'],
    ],
  ],
  [
    'dist/asset-stage.js',
    ['properties/asset-stage', 'tests/asset-reentry'],
    [
      ['cache-across-processors', "a.type + '/' + a.hash", 'a.hash'],
      ['lose-startup-error', 'reject(error);', 'resolve(undefined);'],
      ['serialize-parallel-stage', 'pool.parallelism ?? 1', '1'],
      ['ignore-worker-pressure', '!live.has(id) && pool.whenFull?.()', 'false'],
      ['skip-inflight-sharing-at-capacity', '!live.has(id) && pool.whenFull?.()', 'pool.whenFull?.()'],
      [
        'publish-after-decoder',
        'live.set(id, slot);\n        start();',
        'start();\n        live.set(id, slot);',
      ],
      ['leak-abandoned-bitmap', 'retire(value);', 'void value;'],
      ['leak-released-bitmap', 'retire(slot.value);', 'void slot.value;'],
      ['drop-retained-pin', 'slot.refs++;', 'void slot.refs;'],
      ['double-release-pin', 'if (!active)', 'if (false)'],
      ['ignore-last-stage-abort', 'slot.abort.abort();', 'void slot.abort;'],
      ['hold-slot-after-startup-abort', 'else\n                    drop(id, slot);', 'else void slot;'],
      ['abort-shared-decodes', 'if (--slot.refs > 0)', 'if (--slot.refs > 1)'],
      [
        'release-before-detach',
        'held = undefined;\n            for (const [id, slot] of previous)\n                drop(id, slot);',
        'for (const [id, slot] of previous) drop(id, slot); held = undefined;',
      ],
    ],
  ],
  [
    'dist/asset-pool.js',
    worker,
    [
      ['strand-capacity-waiters', 'fail(job, error);\n                    wake();', 'fail(job, error);'],
      [
        'omit-worker-release-wake',
        'running.delete(job.worker);\n            wake();',
        'running.delete(job.worker);',
      ],
      ['reuse-settled-capacity', 'blocked = notify = undefined;', 'notify = undefined;'],
      ['ignore-worker-under-construction', '+ Number(starting)', '+ 0'],
      ['allow-nested-worker-dispatch', 'if (starting)', 'if (false)'],
      [
        'post-after-factory-abort',
        'job.signal.throwIfAborted();\n                job.worker = worker;',
        'job.worker = worker;',
      ],
      [
        'post-after-factory-dispose',
        'if (disposed) {\n                    stop(worker, undefined);',
        'if (false) {\n                    stop(worker, undefined);',
      ],
      ['leak-worker-returned-after-dispose', 'stop(worker, undefined);', 'void worker;'],
      ['ignore-worker-timeout', '}, timeoutMs);', '}, timeoutMs + 1);'],
      ['leak-crashed-worker', 'worker.terminate();', 'void worker;'],
      ['assume-decode-success', 'if (data.ok === true)', 'if (true)'],
      [
        'accept-unreadable-message',
        "stop(worker, Error('Unreadable asset worker response'));",
        'void worker;',
      ],
      ['leak-abort-handler', "job.signal.removeEventListener('abort', job.abort);", 'void job.signal;'],
      ['copy-backing-storage', 'new Uint8Array(job.bytes).buffer', 'job.bytes.buffer.slice(0)'],
      [
        'dispatch-out-of-order',
        'for (const job of queue) {',
        'for (const job of Array.from(queue).reverse()) {',
      ],
    ],
  ],
]
