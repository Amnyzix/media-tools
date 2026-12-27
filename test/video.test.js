import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {
  ffprobeJson,
  generateSyntheticMp4,
  readSseEvents,
  startTestServer,
  uploadMultipart,
  waitForJobTerminal,
} from './helpers.js';

test('video convert (MP4/WebM), compress (preset + target size), trim (fast + precise), GIF 2-pass, SSE, and chaining', async () => {
  const srv = await startTestServer();
  try {
    const mp4Path = path.join(srv.tempDir, 'seed.mp4');
    const mp4Buf = await generateSyntheticMp4(mp4Path, { durationSec: 3, size: '320x240', fps: 15 });
    await fsp.rm(mp4Path, { force: true });

    // 1. Convert to MP4 and verify SSE progress + completed event
    const convMp4 = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/convert',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }],
      { format: 'mp4' }
    );
    assert.equal(convMp4.status, 202);
    const events = await readSseEvents(srv.baseUrl, convMp4.body.jobId);
    assert.ok(events.length > 0, 'expected SSE events');
    assert.equal(events[events.length - 1].event, 'completed');
    const mp4Done = events[events.length - 1].data;
    assert.equal(mp4Done.progress, 100);
    const mp4Dl = await fetch(`${srv.baseUrl}${mp4Done.result.downloadUrl}`);
    assert.equal(mp4Dl.status, 200);
    await mp4Dl.arrayBuffer();

    // 2. Convert to WebM
    const convWebm = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/convert',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }],
      { format: 'webm' }
    );
    assert.equal(convWebm.status, 202);
    const webmDone = await waitForJobTerminal(srv.baseUrl, convWebm.body.jobId);
    assert.equal(webmDone.status, 'completed', webmDone.error || '');
    assert.ok(webmDone.result.filename.endsWith('.webm'));
    const webmDl = await fetch(`${srv.baseUrl}${webmDone.result.downloadUrl}`);
    assert.equal(webmDl.status, 200);
    await webmDl.arrayBuffer();

    // 3. Compress preset (720p)
    const compPreset = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/compress',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }],
      { mode: 'preset', preset: '720p' }
    );
    assert.equal(compPreset.status, 202);
    const compPresetDone = await waitForJobTerminal(srv.baseUrl, compPreset.body.jobId);
    assert.equal(compPresetDone.status, 'completed', compPresetDone.error || '');
    const cpDl = await fetch(`${srv.baseUrl}${compPresetDone.result.downloadUrl}`);
    assert.equal(cpDl.status, 200);
    await cpDl.arrayBuffer();

    // 4. Compress target size (2-pass)
    const compTarget = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/compress',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }],
      { mode: 'target', targetSizeMb: '0.5' }
    );
    assert.equal(compTarget.status, 202);
    const compTargetDone = await waitForJobTerminal(srv.baseUrl, compTarget.body.jobId);
    assert.equal(compTargetDone.status, 'completed', compTargetDone.error || '');
    assert.ok(compTargetDone.result.size > 0);
    const ctDl = await fetch(`${srv.baseUrl}${compTargetDone.result.downloadUrl}`);
    assert.equal(ctDl.status, 200);
    await ctDl.arrayBuffer();

    // 5. Trim fast (-c copy)
    const trimFast = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/trim',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }],
      { start: '0', end: '2', mode: 'fast' }
    );
    assert.equal(trimFast.status, 202);
    const trimFastDone = await waitForJobTerminal(srv.baseUrl, trimFast.body.jobId);
    assert.equal(trimFastDone.status, 'completed', trimFastDone.error || '');
    const tfDl = await fetch(`${srv.baseUrl}${trimFastDone.result.downloadUrl}`);
    assert.equal(tfDl.status, 200);
    await tfDl.arrayBuffer();

    // 6. Trim precise -> then chain server-side into Video to GIF (no re-upload!)
    const trimPrecise = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/trim',
      [{ buffer: mp4Buf, filename: 'chain.mp4', mimeType: 'video/mp4' }],
      { start: '0.5', end: '2.0', mode: 'precise' }
    );
    assert.equal(trimPrecise.status, 202);
    const trimPreciseDone = await waitForJobTerminal(srv.baseUrl, trimPrecise.body.jobId);
    assert.equal(trimPreciseDone.status, 'completed', trimPreciseDone.error || '');

    // Non-destructive video preview returns 200 with video/ content-type and preserves job for chaining
    const prevVideoRes = await fetch(`${srv.baseUrl}/api/jobs/${trimPreciseDone.id}/preview`);
    assert.equal(prevVideoRes.status, 200);
    assert.match(prevVideoRes.headers.get('content-type') || '', /^video\//);
    await prevVideoRes.arrayBuffer();

    // Chain directly from trimPreciseDone.id to /api/jobs/video/gif
    const gifRes = await fetch(`${srv.baseUrl}/api/jobs/video/gif`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceJobId: trimPreciseDone.id,
        fps: 10,
        width: 240,
      }),
    });
    assert.equal(gifRes.status, 202);
    const gifBody = await gifRes.json();
    const gifDone = await waitForJobTerminal(srv.baseUrl, gifBody.jobId);
    assert.equal(gifDone.status, 'completed', gifDone.error || '');
    assert.equal(gifDone.result.mimeType, 'image/gif');

    const gifDl = await fetch(`${srv.baseUrl}${gifDone.result.downloadUrl}`);
    assert.equal(gifDl.status, 200);
    const gifBuf = Buffer.from(await gifDl.arrayBuffer());
    const gifMeta = await sharp(gifBuf).metadata();
    assert.equal(gifMeta.format, 'gif');
    assert.equal(gifMeta.width, 240);

    // Clean up source chained job explicitly
    await fetch(`${srv.baseUrl}/api/jobs/${trimPreciseDone.id}`, { method: 'DELETE' });

    // 6b. Regression test: UTF-8 accented filename preserved + fast precise trim duration
    const utf8Name = 'Luns - En Méditerranée.mp4';
    const utf8Trim = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/trim',
      [{ buffer: mp4Buf, filename: utf8Name, mimeType: 'video/mp4' }],
      { start: '0.5', end: '2.0', mode: 'precise' }
    );
    assert.equal(utf8Trim.status, 202);
    const utf8Done = await waitForJobTerminal(srv.baseUrl, utf8Trim.body.jobId);
    assert.equal(utf8Done.status, 'completed', utf8Done.error || '');
    assert.equal(utf8Done.result.filename, 'Luns - En Méditerranée-trim.mp4');
    const utf8Dl = await fetch(`${srv.baseUrl}${utf8Done.result.downloadUrl}`);
    assert.equal(utf8Dl.status, 200);
    const disposition = utf8Dl.headers.get('content-disposition') || '';
    assert.ok(
      disposition.includes("UTF-8''Luns%20-%20En%20M%C3%A9diterran%C3%A9e-trim.mp4"),
      `unexpected Content-Disposition: ${disposition}`
    );
    const utf8OutPath = path.join(srv.tempDir, 'utf8-trimmed.mp4');
    await fsp.writeFile(utf8OutPath, Buffer.from(await utf8Dl.arrayBuffer()));
    const utf8Probe = await ffprobeJson(utf8OutPath);
    const utf8Duration = Number(utf8Probe.format.duration);
    assert.ok(
      utf8Duration >= 1.2 && utf8Duration <= 1.8,
      `expected ~1.5s trimmed video, got ${utf8Duration}s`
    );
    await fsp.rm(utf8OutPath, { force: true });

    // Confirm no disguised non-video passes validation
    const bad = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/video/convert',
      [{ buffer: Buffer.from('hello world'), filename: 'fake.mp4', mimeType: 'video/mp4' }],
      { format: 'mp4' }
    );
    assert.equal(bad.status, 400);

    const probeCheck = await uploadMultipart(
      srv.baseUrl,
      '/api/probe',
      [{ buffer: mp4Buf, filename: 'input.mp4', mimeType: 'video/mp4' }]
    );
    assert.equal(probeCheck.status, 200);
    assert.equal(probeCheck.body.kind, 'video');
    assert.equal(probeCheck.body.width, 320);
    assert.equal(probeCheck.body.height, 240);
    assert.equal(probeCheck.body.hasAudio, true);
  } finally {
    await srv.close();
  }
});
