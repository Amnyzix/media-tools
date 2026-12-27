import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { runFfmpeg } from '../src/services/ffmpegRunner.js';
import { HwAccelService } from '../src/services/hwaccel.js';
import { JobManager } from '../src/services/jobManager.js';
import { StorageService } from '../src/services/storage.js';

test('storage creates 0700 temp dir and sweeps leftovers on init', async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mls-storage-'));
  const tempDir = path.join(base, 'work');
  try {
    await fsp.mkdir(path.join(tempDir, 'stale-dir'), { recursive: true, mode: 0o755 });
    await fsp.writeFile(path.join(tempDir, 'stale-dir', 'leftover.bin'), 'stale');

    const storage = new StorageService(loadConfig({ TEMP_DIR: tempDir }));
    await storage.init();

    const stat = await fsp.stat(tempDir);
    assert.equal(stat.mode & 0o777, 0o700);
    const entries = await fsp.readdir(tempDir);
    assert.deepEqual(entries, [], 'startup sweep should clear leftover temp entries');
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test('jobManager enforces FIFO order and concurrency 1 (video) / 2 (media)', async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mls-queue-'));
  const storage = new StorageService(loadConfig({ TEMP_DIR: base }));
  await storage.init();
  const jm = new JobManager({ storage, videoConcurrency: 1, mediaConcurrency: 2 });

  try {
    const videoOrder = [];
    let videoActive = 0;
    let videoMax = 0;

    const vJobs = [1, 2, 3].map((idx) =>
      jm.enqueue({
        queue: 'video',
        pole: 'video',
        action: 'convert',
        runner: async () => {
          videoActive += 1;
          videoMax = Math.max(videoMax, videoActive);
          videoOrder.push(`start-${idx}`);
          await new Promise((r) => setTimeout(r, 40));
          videoOrder.push(`end-${idx}`);
          videoActive -= 1;
          return { filename: `v${idx}.mp4`, mimeType: 'video/mp4', size: 1, outputPath: '' };
        },
      })
    );

    let mediaActive = 0;
    let mediaMax = 0;
    const mJobs = [1, 2, 3, 4].map((idx) =>
      jm.enqueue({
        queue: 'media',
        pole: 'image',
        action: 'convert',
        runner: async () => {
          mediaActive += 1;
          mediaMax = Math.max(mediaMax, mediaActive);
          await new Promise((r) => setTimeout(r, 60));
          mediaActive -= 1;
          return { filename: `m${idx}.webp`, mimeType: 'image/webp', size: 1, outputPath: '' };
        },
      })
    );

    await new Promise((r) => setTimeout(r, 350));

    assert.equal(videoMax, 1);
    assert.deepEqual(videoOrder, ['start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3']);
    assert.equal(mediaMax, 2);
    assert.ok(vJobs.every((j) => j.status === 'completed'));
    assert.ok(mJobs.every((j) => j.status === 'completed'));
  } finally {
    await jm.shutdown();
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test('AbortController cancels running ffmpeg cleanly with SIGTERM', async () => {
  const ac = new AbortController();
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'mls-abort-'));
  const outPath = path.join(base, 'slow.mp4');

  try {
    const start = Date.now();
    const promise = runFfmpeg({
      args: [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=640x480:rate=30:duration=60',
        '-c:v',
        'libx264',
        '-preset',
        'slow',
        outPath,
      ],
      durationSec: 60,
      signal: ac.signal,
    });

    setTimeout(() => ac.abort(), 200);

    await assert.rejects(promise, (err) => err.name === 'AbortError');
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 5000, `expected quick cancellation, took ${elapsed}ms`);
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
});

test('hwaccel falls back to CPU automatically when VAAPI fails', async () => {
  const config = loadConfig({ FFMPEG_HWACCEL: 'vaapi', VAAPI_DEVICE: '/dev/dri/nonexistent' });
  const hw = new HwAccelService(config);
  const status = await hw.detect();
  assert.equal(status.active, 'cpu');

  let calls = 0;
  let fallbackNotified = false;
  const result = await hw.runWithFallback({
    primaryArgs: ['primary'],
    fallbackArgs: ['fallback'],
    durationSec: 1,
    usePrimary: true,
    onFallback: () => {
      fallbackNotified = true;
    },
    runner: async ({ args }) => {
      calls += 1;
      if (args[0] === 'primary') {
        throw new Error('VAAPI init failed');
      }
      return { stderr: '' };
    },
  });

  assert.equal(calls, 2);
  assert.equal(fallbackNotified, true);
  assert.equal(result.hwaccelUsed, 'cpu');
  assert.equal(result.fellBack, true);
});
