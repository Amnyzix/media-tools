import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { startTestServer, uploadMultipart, waitForJobTerminal } from './helpers.js';

async function makeTestJpegWithExif(width = 400, height = 300) {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 80, g: 140, b: 200 },
    },
  })
    .withMetadata({ exif: { IFD0: { Make: 'TestCam', Model: 'ModelX', Artist: 'SecretUser' } } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

test('image convert single, batch ZIP, resize, strip-exif, validation, and post-download cleanup', async () => {
  const srv = await startTestServer();
  try {
    const sampleJpg = await makeTestJpegWithExif(400, 300);
    const metaBefore = await sharp(sampleJpg).metadata();
    assert.ok(metaBefore.exif, 'test JPEG should contain EXIF metadata');

    // 1. Single convert to WebP + download + immediate temp deletion
    const conv = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/convert',
      [{ buffer: sampleJpg, filename: 'photo.jpg', mimeType: 'image/jpeg' }],
      { format: 'webp', quality: '80' }
    );
    assert.equal(conv.status, 202);
    const convDone = await waitForJobTerminal(srv.baseUrl, conv.body.jobId);
    assert.equal(convDone.status, 'completed');
    assert.equal(convDone.result.filename, 'photo.webp');

    const dl = await fetch(`${srv.baseUrl}${convDone.result.downloadUrl}`);
    assert.equal(dl.status, 200);
    const outBuf = Buffer.from(await dl.arrayBuffer());
    const outMeta = await sharp(outBuf).metadata();
    assert.equal(outMeta.format, 'webp');

    // Confirm immediate cleanup on disk after download finishes
    await new Promise((r) => setTimeout(r, 100));
    const entriesAfter = await fsp.readdir(srv.tempDir);
    assert.equal(entriesAfter.includes(conv.body.jobId), false);

    // Second download should return 410 Gone
    const dlAgain = await fetch(`${srv.baseUrl}${convDone.result.downloadUrl}`);
    assert.equal(dlAgain.status, 410);

    // 2. Batch convert to PNG returns ZIP archive
    const batch = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/convert',
      [
        { buffer: sampleJpg, filename: 'one.jpg', mimeType: 'image/jpeg' },
        { buffer: sampleJpg, filename: 'two.jpg', mimeType: 'image/jpeg' },
      ],
      { format: 'png', quality: '85' }
    );
    assert.equal(batch.status, 202);
    const batchDone = await waitForJobTerminal(srv.baseUrl, batch.body.jobId);
    assert.equal(batchDone.status, 'completed');
    assert.equal(batchDone.result.mimeType, 'application/zip');
    assert.ok(batchDone.result.filename.endsWith('.zip'));
    const zipDl = await fetch(`${srv.baseUrl}${batchDone.result.downloadUrl}`);
    assert.equal(zipDl.status, 200);
    const zipBuf = Buffer.from(await zipDl.arrayBuffer());
    // ZIP magic bytes: PK\x03\x04
    assert.equal(zipBuf[0], 0x50);
    assert.equal(zipBuf[1], 0x4b);

    // 3. Resize keeping aspect ratio
    const resize = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { width: '200', keepAspectRatio: 'true', withoutEnlargement: 'true' }
    );
    assert.equal(resize.status, 202);
    const resizeDone = await waitForJobTerminal(srv.baseUrl, resize.body.jobId);
    assert.equal(resizeDone.status, 'completed');
    const resizeDl = await fetch(`${srv.baseUrl}${resizeDone.result.downloadUrl}`);
    const resizedMeta = await sharp(Buffer.from(await resizeDl.arrayBuffer())).metadata();
    assert.equal(resizedMeta.width, 200);
    assert.equal(resizedMeta.height, 150);

    // 3b. Resize by percentage keeping aspect ratio (50% of 400x300 -> 200x150)
    const resizePct = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { operation: 'resize', unit: 'percent', percent: '50', keepAspectRatio: 'true' }
    );
    assert.equal(resizePct.status, 202);
    const resizePctDone = await waitForJobTerminal(srv.baseUrl, resizePct.body.jobId);
    assert.equal(resizePctDone.status, 'completed');
    const resizePctDl = await fetch(`${srv.baseUrl}${resizePctDone.result.downloadUrl}`);
    const resizedPctMeta = await sharp(Buffer.from(await resizePctDl.arrayBuffer())).metadata();
    assert.equal(resizedPctMeta.width, 200);
    assert.equal(resizedPctMeta.height, 150);

    // 3c. Resize by percentage without aspect ratio lock (50% x 25% of 400x300 -> 200x75)
    const resizePctFree = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { operation: 'resize', unit: 'percent', widthPercent: '50', heightPercent: '25', keepAspectRatio: 'false' }
    );
    assert.equal(resizePctFree.status, 202);
    const resizePctFreeDone = await waitForJobTerminal(srv.baseUrl, resizePctFree.body.jobId);
    assert.equal(resizePctFreeDone.status, 'completed');
    const resizePctFreeDl = await fetch(`${srv.baseUrl}${resizePctFreeDone.result.downloadUrl}`);
    const resizedPctFreeMeta = await sharp(Buffer.from(await resizePctFreeDl.arrayBuffer())).metadata();
    assert.equal(resizedPctFreeMeta.width, 200);
    assert.equal(resizedPctFreeMeta.height, 75);

    // 3d. Crop by exact Width x Height (200x200)
    const cropPx = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { operation: 'crop', unit: 'px', width: '200', height: '200', keepAspectRatio: 'true', position: 'center' }
    );
    assert.equal(cropPx.status, 202);
    const cropPxDone = await waitForJobTerminal(srv.baseUrl, cropPx.body.jobId);
    assert.equal(cropPxDone.status, 'completed');
    assert.ok(cropPxDone.result.filename.includes('-cropped'));
    const cropPxDl = await fetch(`${srv.baseUrl}${cropPxDone.result.downloadUrl}`);
    const cropPxMeta = await sharp(Buffer.from(await cropPxDl.arrayBuffer())).metadata();
    assert.equal(cropPxMeta.width, 200);
    assert.equal(cropPxMeta.height, 200);

    // 3e. Crop by aspect ratio preset (1:1 on 400x300 -> 300x300)
    const cropRatio = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { operation: 'crop', unit: 'px', aspectRatio: '1:1', position: 'center' }
    );
    assert.equal(cropRatio.status, 202);
    const cropRatioDone = await waitForJobTerminal(srv.baseUrl, cropRatio.body.jobId);
    assert.equal(cropRatioDone.status, 'completed');
    const cropRatioDl = await fetch(`${srv.baseUrl}${cropRatioDone.result.downloadUrl}`);
    const cropRatioMeta = await sharp(Buffer.from(await cropRatioDl.arrayBuffer())).metadata();
    assert.equal(cropRatioMeta.width, 300);
    assert.equal(cropRatioMeta.height, 300);

    // 3f. Crop by percentage (50% center on 400x300 -> 200x150)
    const cropPct = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'wide.jpg', mimeType: 'image/jpeg' }],
      { operation: 'crop', unit: 'percent', percent: '50', keepAspectRatio: 'true', position: 'center' }
    );
    assert.equal(cropPct.status, 202);
    const cropPctDone = await waitForJobTerminal(srv.baseUrl, cropPct.body.jobId);
    assert.equal(cropPctDone.status, 'completed');
    const cropPctDl = await fetch(`${srv.baseUrl}${cropPctDone.result.downloadUrl}`);
    const cropPctMeta = await sharp(Buffer.from(await cropPctDl.arrayBuffer())).metadata();
    assert.equal(cropPctMeta.width, 200);
    assert.equal(cropPctMeta.height, 150);

    // 3g. Manual exact crop rectangle (x=50, y=40, w=180, h=120 on 400x300 -> 180x120)
    const cropManual = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'manual.jpg', mimeType: 'image/jpeg' }],
      { operation: 'crop', cropX: '50', cropY: '40', cropWidth: '180', cropHeight: '120' }
    );
    assert.equal(cropManual.status, 202);
    const cropManualDone = await waitForJobTerminal(srv.baseUrl, cropManual.body.jobId);
    assert.equal(cropManualDone.status, 'completed');

    // Non-destructive preview returns image bytes without deleting job
    const prevRes = await fetch(`${srv.baseUrl}/api/jobs/${cropManual.body.jobId}/preview`);
    assert.equal(prevRes.status, 200);
    const prevMeta = await sharp(Buffer.from(await prevRes.arrayBuffer())).metadata();
    assert.equal(prevMeta.width, 180);
    assert.equal(prevMeta.height, 120);

    // Download still works right after preview
    const cropManualDl = await fetch(`${srv.baseUrl}${cropManualDone.result.downloadUrl}`);
    assert.equal(cropManualDl.status, 200);
    const cropManualMeta = await sharp(Buffer.from(await cropManualDl.arrayBuffer())).metadata();
    assert.equal(cropManualMeta.width, 180);
    assert.equal(cropManualMeta.height, 120);

    // 3h. Manual crop out-of-bounds clamping (x=350, y=250, w=200, h=200 on 400x300 -> 50x50)
    const cropClamp = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/resize',
      [{ buffer: sampleJpg, filename: 'clamp.jpg', mimeType: 'image/jpeg' }],
      { operation: 'crop', cropX: '350', cropY: '250', cropWidth: '200', cropHeight: '200' }
    );
    assert.equal(cropClamp.status, 202);
    const cropClampDone = await waitForJobTerminal(srv.baseUrl, cropClamp.body.jobId);
    assert.equal(cropClampDone.status, 'completed');
    const cropClampDl = await fetch(`${srv.baseUrl}${cropClampDone.result.downloadUrl}`);
    const cropClampMeta = await sharp(Buffer.from(await cropClampDl.arrayBuffer())).metadata();
    assert.equal(cropClampMeta.width, 50);
    assert.equal(cropClampMeta.height, 50);

    // 3i. Dedicated /api/jobs/image/crop endpoint (manual rectangle -> 160x100)
    const cropEndpoint = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/crop',
      [{ buffer: sampleJpg, filename: 'direct.jpg', mimeType: 'image/jpeg' }],
      { cropX: '20', cropY: '30', cropWidth: '160', cropHeight: '100' }
    );
    assert.equal(cropEndpoint.status, 202);
    const cropEndpointDone = await waitForJobTerminal(srv.baseUrl, cropEndpoint.body.jobId);
    assert.equal(cropEndpointDone.status, 'completed');
    assert.ok(cropEndpointDone.result.filename.includes('-cropped'));
    const cropEndpointDl = await fetch(`${srv.baseUrl}${cropEndpointDone.result.downloadUrl}`);
    const cropEndpointMeta = await sharp(Buffer.from(await cropEndpointDl.arrayBuffer())).metadata();
    assert.equal(cropEndpointMeta.width, 160);
    assert.equal(cropEndpointMeta.height, 100);

    // 4. Strip EXIF metadata + inspect metadata via /api/probe before and after
    const probeBefore = await uploadMultipart(
      srv.baseUrl,
      '/api/probe',
      [{ buffer: sampleJpg, filename: 'private.jpg', mimeType: 'image/jpeg' }]
    );
    assert.equal(probeBefore.status, 200);
    assert.equal(probeBefore.body.metadata.hasExif, true);
    assert.equal(probeBefore.body.metadata.hasAny, true);
    assert.ok(probeBefore.body.metadata.entries.some((e) => e.value === 'TestCam'));
    assert.ok(probeBefore.body.metadata.entries.some((e) => e.value === 'ModelX'));
    const artistEntry = probeBefore.body.metadata.entries.find((e) => e.value === 'SecretUser');
    assert.ok(artistEntry, 'expected Artist entry in parsed EXIF');
    assert.equal(artistEntry.sensitive, true);

    const strip = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/strip-exif',
      [{ buffer: sampleJpg, filename: 'private.jpg', mimeType: 'image/jpeg' }]
    );
    assert.equal(strip.status, 202);
    const stripDone = await waitForJobTerminal(srv.baseUrl, strip.body.jobId);
    assert.equal(stripDone.status, 'completed');
    const stripDl = await fetch(`${srv.baseUrl}${stripDone.result.downloadUrl}`);
    const strippedBuf = Buffer.from(await stripDl.arrayBuffer());
    const strippedMeta = await sharp(strippedBuf).metadata();
    assert.equal(strippedMeta.exif, undefined, 'EXIF metadata must be removed');

    const probeAfter = await uploadMultipart(
      srv.baseUrl,
      '/api/probe',
      [{ buffer: strippedBuf, filename: 'clean.jpg', mimeType: 'image/jpeg' }]
    );
    assert.equal(probeAfter.status, 200);
    assert.equal(probeAfter.body.metadata.hasAny, false);
    assert.deepEqual(probeAfter.body.metadata.entries, []);

    // 5. Reject disguised non-image file and clean up temp dir
    const fake = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/convert',
      [{ buffer: Buffer.from('not an image at all'), filename: 'fake.png', mimeType: 'image/png' }],
      { format: 'webp' }
    );
    assert.equal(fake.status, 400);
    const remaining = await fsp.readdir(srv.tempDir);
    assert.deepEqual(remaining, [], 'failed validation must leave no temp files');

    // 6. Convert to AVIF
    const avifJob = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/convert',
      [{ buffer: sampleJpg, filename: 'av.jpg', mimeType: 'image/jpeg' }],
      { format: 'avif', quality: '60' }
    );
    assert.equal(avifJob.status, 202);
    const avifDone = await waitForJobTerminal(srv.baseUrl, avifJob.body.jobId);
    assert.equal(avifDone.status, 'completed');
    const avifDl = await fetch(`${srv.baseUrl}${avifDone.result.downloadUrl}`);
    assert.equal(avifDl.status, 200);
    const avifBuf = Buffer.from(await avifDl.arrayBuffer());
    assert.ok(avifBuf.length > 0);
  } finally {
    await srv.close();
  }
});

test('image HEIC convert either succeeds or returns clear 422 when libheif is absent', async () => {
  const srv = await startTestServer();
  try {
    const sample = await makeTestJpegWithExif(120, 90);
    const job = await uploadMultipart(
      srv.baseUrl,
      '/api/jobs/image/convert',
      [{ buffer: sample, filename: 'sample.jpg', mimeType: 'image/jpeg' }],
      { format: 'heic', quality: '75' }
    );
    assert.equal(job.status, 202);
    const done = await waitForJobTerminal(srv.baseUrl, job.body.jobId);
    if (done.status === 'completed') {
      assert.equal(path.extname(done.result.filename), '.heic');
      const dl = await fetch(`${srv.baseUrl}${done.result.downloadUrl}`);
      assert.equal(dl.status, 200);
    } else {
      assert.equal(done.status, 'failed');
      assert.match(done.error, /HEIC encoding is not available|libheif/i);
    }
  } finally {
    await srv.close();
  }
});
