import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const execFileAsync = promisify(execFile);

export async function startTestServer(overrides = {}) {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mls-test-'));
  const config = loadConfig({
    PORT: '0',
    TEMP_DIR: tempDir,
    NODE_ENV: 'test',
    ...overrides,
  });

  const ctx = await createApp(config);
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    await ctx.shutdown();
    await fsp.rm(tempDir, { recursive: true, force: true });
  };

  return { ...ctx, config, tempDir, baseUrl, close };
}

export async function uploadMultipart(baseUrl, routePath, files, fields = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  for (const file of files) {
    const blob = new Blob([file.buffer], { type: file.mimeType || 'application/octet-stream' });
    form.append('files', blob, file.filename);
  }
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: 'POST',
    body: form,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body };
}

export async function waitForJobTerminal(baseUrl, jobId, timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${baseUrl}/api/jobs/${jobId}`);
    if (!res.ok) {
      throw new Error(`Polling job ${jobId} failed with ${res.status}`);
    }
    const job = await res.json();
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Job ${jobId} timed out after ${timeoutMs}ms`);
}

export async function readSseEvents(baseUrl, jobId, timeoutMs = 60000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const events = [];

  try {
    const res = await fetch(`${baseUrl}/api/jobs/${jobId}/events`, { signal: ac.signal });
    if (!res.ok) {
      throw new Error(`SSE failed with status ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataRaw = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
        }
        if (dataRaw) {
          try {
            events.push({ event: eventName, data: JSON.parse(dataRaw) });
          } catch {
            // Skip non-JSON payloads.
          }
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  return events;
}

export async function generateSyntheticWav(outPath, durationSec = 2.5) {
  await execFileAsync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${durationSec}`,
    '-c:a',
    'pcm_s16le',
    outPath,
  ]);
  return fsp.readFile(outPath);
}

export async function generateSyntheticMp4(outPath, { durationSec = 3, size = '320x240', fps = 15 } = {}) {
  await execFileAsync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=${fps}:duration=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    outPath,
  ]);
  return fsp.readFile(outPath);
}

export async function ffprobeJson(filePath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  return JSON.parse(stdout);
}
