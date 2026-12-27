import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  ffprobeJson,
  generateSyntheticMp4,
  generateSyntheticWav,
  startTestServer,
  uploadMultipart,
  waitForJobTerminal,
} from './helpers.js';

test('audio convert (MP3, FLAC, OGG, M4A, OPUS, WAV), extract from video, and trim', async () => {
  const srv = await startTestServer();
  try {
    const wavPath = path.join(srv.tempDir, 'seed.wav');
    const mp4Path = path.join(srv.tempDir, 'seed.mp4');
    const wavBuf = await generateSyntheticWav(wavPath, 2.5);
    const mp4Buf = await generateSyntheticMp4(mp4Path, { durationSec: 2.5 });
    await fsp.rm(wavPath, { force: true });
    await fsp.rm(mp4Path, { force: true });

    // Convert WAV -> MP3, WAV, FLAC, OGG, M4A, OPUS
    for (const fmt of ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'opus']) {
      const submit = await uploadMultipart(
        srv.baseUrl,
        '/api/jobs/audio/convert',
        [{ buffer: wavBuf, filename: 'tone.wav', mimeType: 'audio/wav' }],
        { format: fmt, bitrate: '128k' }
      );
      assert.equal(submit.status, 202, `expected 202 for ${fmt}`);
      const done = await waitForJobTerminal(srv.baseUrl, submit.body.jobId);
      assert.equal(done.status, 'completed', `audio convert failed for ${fmt}: ${done.error}`);
      assert.ok(done.result.filename.endsWith(`.${fmt}`));
      const dl = await fetch(`${srv.baseUrl}${done.result.downloadUrl}`);
      assert.equal(dl.status, 200);
      const bytes = Buffer.from(await dl.arrayBuffer());
      assert.ok(bytes.length > 100);
    }

    // Extract audio track from video
    const extSubmit = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/audio/extract',
      [{ buffer: mp4Buf, filename: 'clip.mp4', mimeType: 'video/mp4' }],
      { format: 'mp3', bitrate: '192k' }
    );
    assert.equal(extSubmit.status, 202);
    const extDone = await waitForJobTerminal(srv.baseUrl, extSubmit.body.jobId);
    assert.equal(extDone.status, 'completed');
    assert.equal(extDone.result.kind, 'audio');

    // Non-destructive audio preview returns 200 with audio content-type and preserves job for chaining
    const prevAudioRes = await fetch(`${srv.baseUrl}/api/jobs/${extDone.id}/preview`);
    assert.equal(prevAudioRes.status, 200);
    assert.match(prevAudioRes.headers.get('content-type') || '', /^audio\//);
    await prevAudioRes.arrayBuffer();

    // Chain extracted audio directly into audio/trim without re-upload
    const chainTrimRes = await fetch(`${srv.baseUrl}/api/jobs/audio/trim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceJobId: extDone.id,
        start: '0.2',
        end: '1.4',
        format: 'wav',
      }),
    });
    assert.equal(chainTrimRes.status, 202);
    const chainTrimBody = await chainTrimRes.json();
    const chainTrimDone = await waitForJobTerminal(srv.baseUrl, chainTrimBody.jobId);
    assert.equal(chainTrimDone.status, 'completed');
    const chainTrimDl = await fetch(`${srv.baseUrl}${chainTrimDone.result.downloadUrl}`);
    assert.equal(chainTrimDl.status, 200);
    await chainTrimDl.arrayBuffer();

    const extDl = await fetch(`${srv.baseUrl}${extDone.result.downloadUrl}`);
    assert.equal(extDl.status, 200);
    const extOut = path.join(srv.tempDir, 'extracted.mp3');
    await fsp.writeFile(extOut, Buffer.from(await extDl.arrayBuffer()));
    const extProbe = await ffprobeJson(extOut);
    assert.ok(extProbe.streams.some((s) => s.codec_type === 'audio'));
    await fsp.rm(extOut, { force: true });

    // Trim audio segment (0.5s -> 1.8s)
    const trimSubmit = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/audio/trim',
      [{ buffer: wavBuf, filename: 'tone.wav', mimeType: 'audio/wav' }],
      { start: '0.5', end: '1.8', format: 'wav' }
    );
    assert.equal(trimSubmit.status, 202);
    const trimDone = await waitForJobTerminal(srv.baseUrl, trimSubmit.body.jobId);
    assert.equal(trimDone.status, 'completed');
    const trimDl = await fetch(`${srv.baseUrl}${trimDone.result.downloadUrl}`);
    const trimOut = path.join(srv.tempDir, 'trimmed.wav');
    await fsp.writeFile(trimOut, Buffer.from(await trimDl.arrayBuffer()));
    const trimProbe = await ffprobeJson(trimOut);
    const duration = Number(trimProbe.format.duration);
    assert.ok(duration >= 1.1 && duration <= 1.5, `expected ~1.3s trimmed audio, got ${duration}s`);
    await fsp.rm(trimOut, { force: true });
  } finally {
    await srv.close();
  }
});
