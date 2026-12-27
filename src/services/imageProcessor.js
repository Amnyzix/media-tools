import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import archiver from 'archiver';
import sharp from 'sharp';
import { createAbortError } from './ffmpegRunner.js';
import { sanitizeFilename } from './storage.js';

const execFileAsync = promisify(execFile);

const FORMAT_META = {
  jpg: { sharpFormat: 'jpeg', ext: '.jpg', mime: 'image/jpeg' },
  jpeg: { sharpFormat: 'jpeg', ext: '.jpg', mime: 'image/jpeg' },
  png: { sharpFormat: 'png', ext: '.png', mime: 'image/png' },
  webp: { sharpFormat: 'webp', ext: '.webp', mime: 'image/webp' },
  avif: { sharpFormat: 'avif', ext: '.avif', mime: 'image/avif' },
  heic: { sharpFormat: 'heic', ext: '.heic', mime: 'image/heic' },
};

let cachedHeifCaps = null;

async function commandExists(cmd, args = ['--version']) {
  try {
    await execFileAsync(cmd, args);
    return true;
  } catch (err) {
    return err.code !== 'ENOENT';
  }
}

async function heifEncHasHevcEncoder() {
  try {
    const { stdout } = await execFileAsync('heif-enc', ['--list-encoders']);
    const lines = String(stdout || '').split(/\r?\n/);
    const headerIdx = lines.findIndex((line) => /HEVC encoders:/i.test(line));
    if (headerIdx === -1) return true;
    for (let i = headerIdx + 1; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      if (/^[A-Za-z0-9/+\s-]+encoders:/i.test(trimmed)) return false;
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export async function detectHeifCapabilities() {
  if (cachedHeifCaps) return cachedHeifCaps;
  const [heifEncBin, heifConvert] = await Promise.all([
    commandExists('heif-enc', ['--version']),
    commandExists('heif-convert', ['--version']),
  ]);
  const heifEnc = heifEncBin ? await heifEncHasHevcEncoder() : false;
  const sharpHeifEncode = Boolean(sharp.format?.heif?.output?.file);
  const sharpHeifDecode = Boolean(sharp.format?.heif?.input?.file);

  cachedHeifCaps = {
    heifEnc,
    heifConvert,
    sharpHeifEncode,
    sharpHeifDecode,
    canEncode: heifEnc || sharpHeifEncode,
    canDecode: heifConvert || sharpHeifDecode,
  };
  return cachedHeifCaps;
}

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

function parseBoundedInt(value, min, max, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseBoundedFloat(value, min, max, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number.parseFloat(String(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

const CROP_ASPECT_RATIOS = {
  '1:1': [1, 1],
  '16:9': [16, 9],
  '4:3': [4, 3],
  '3:2': [3, 2],
  '9:16': [9, 16],
};

const CROP_POSITIONS = {
  center: 'centre',
  centre: 'centre',
  attention: 'attention',
  north: 'north',
  south: 'south',
  west: 'west',
  east: 'east',
};

function getOrientedDimensions(probe) {
  const w = Number(probe?.width) || 0;
  const h = Number(probe?.height) || 0;
  const orientation = Number(probe?.orientation) || 1;
  if (orientation >= 5 && orientation <= 8) {
    return { width: h, height: w };
  }
  return { width: w, height: h };
}

function computeCropRect(orientedW, orientedH, cropW, cropH, positionKey) {
  let left = Math.floor((orientedW - cropW) / 2);
  let top = Math.floor((orientedH - cropH) / 2);
  if (positionKey === 'west') left = 0;
  else if (positionKey === 'east') left = Math.max(0, orientedW - cropW);
  if (positionKey === 'north') top = 0;
  else if (positionKey === 'south') top = Math.max(0, orientedH - cropH);
  return {
    left: Math.max(0, Math.min(Math.max(0, orientedW - cropW), left)),
    top: Math.max(0, Math.min(Math.max(0, orientedH - cropH), top)),
  };
}

function resolveOutputFormat(requested, sourceFormat) {
  if (requested) {
    const key = String(requested).trim().toLowerCase();
    if (!FORMAT_META[key]) {
      const err = new Error(`Unsupported target image format: ${requested}`);
      err.statusCode = 400;
      throw err;
    }
    return FORMAT_META[key];
  }
  const srcKey = String(sourceFormat || '').trim().toLowerCase();
  if (FORMAT_META[srcKey]) {
    return FORMAT_META[srcKey];
  }
  return FORMAT_META.png;
}

async function decodeInputToSharp(inputPath, sourceFormat, tempDir, config) {
  try {
    const pipeline = sharp(inputPath, { failOn: 'error' });
    // Force header check so unsupported HEIC codec errors trigger fallback cleanly.
    await pipeline.metadata();
    return { pipeline, tempFile: null };
  } catch (sharpErr) {
    if (String(sourceFormat).toLowerCase() !== 'heic') {
      throw sharpErr;
    }
    const tempPng = path.join(tempDir, `decoded-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
    const caps = await detectHeifCapabilities();
    if (caps.heifConvert) {
      await execFileAsync('heif-convert', [inputPath, tempPng]);
      return { pipeline: sharp(tempPng), tempFile: tempPng };
    }
    await execFileAsync(config.ffmpegBin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inputPath,
      '-frames:v',
      '1',
      tempPng,
    ]);
    return { pipeline: sharp(tempPng), tempFile: tempPng };
  }
}

async function writeWithFormat(pipeline, formatMeta, quality, outputPath, tempDir) {
  const q = parseBoundedInt(quality, 1, 100, 82);

  if (formatMeta.sharpFormat === 'jpeg') {
    await pipeline.jpeg({ quality: q, mozjpeg: true }).toFile(outputPath);
    return;
  }
  if (formatMeta.sharpFormat === 'png') {
    const compressionLevel = Math.max(0, Math.min(9, Math.round((100 - q) / 11)));
    await pipeline.png({ compressionLevel }).toFile(outputPath);
    return;
  }
  if (formatMeta.sharpFormat === 'webp') {
    await pipeline.webp({ quality: q }).toFile(outputPath);
    return;
  }
  if (formatMeta.sharpFormat === 'avif') {
    await pipeline.avif({ quality: q }).toFile(outputPath);
    return;
  }
  if (formatMeta.sharpFormat === 'heic') {
    try {
      await pipeline.heif({ compression: 'hevc', quality: q }).toFile(outputPath);
      return;
    } catch {
      const caps = await detectHeifCapabilities();
      if (!caps.heifEnc) {
        const err = new Error(
          'HEIC encoding is not available on this host. Install libheif-examples or run the official Docker image.'
        );
        err.statusCode = 422;
        throw err;
      }
      const tempPng = path.join(tempDir, `heif-src-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
      try {
        await pipeline.png({ compressionLevel: 2 }).toFile(tempPng);
        try {
          await execFileAsync('heif-enc', ['-q', String(q), '-o', outputPath, tempPng]);
        } catch (heifErr) {
          const detail = String(`${heifErr?.message || ''} ${heifErr?.stderr || ''}`);
          if (/no hevc encoder available|unsupported.*hevc|encoder.*not available/i.test(detail)) {
            const err = new Error(
              'HEIC encoding is not available on this host (missing libheif x265 HEVC encoder plugin). Install libheif-plugin-x265 or run the official Docker image.'
            );
            err.statusCode = 422;
            throw err;
          }
          throw heifErr;
        }
      } finally {
        await fsp.rm(tempPng, { force: true }).catch(() => {});
      }
      return;
    }
  }
}

function makeUniqueName(desiredName, usedNames) {
  if (!usedNames.has(desiredName)) {
    usedNames.add(desiredName);
    return desiredName;
  }
  const ext = path.extname(desiredName);
  const stem = path.basename(desiredName, ext);
  let counter = 2;
  let candidate = `${stem}-${counter}${ext}`;
  while (usedNames.has(candidate)) {
    counter += 1;
    candidate = `${stem}-${counter}${ext}`;
  }
  usedNames.add(candidate);
  return candidate;
}

async function createZipArchive(items, zipPath, signal) {
  await new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath, { mode: 0o600 });
    const archive = archiver('zip', { zlib: { level: 6 } });

    const onAbort = () => {
      archive.abort();
      output.destroy();
      reject(createAbortError());
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    output.on('close', () => {
      cleanup();
      resolve();
    });
    output.on('error', (err) => {
      cleanup();
      reject(err);
    });
    archive.on('error', (err) => {
      cleanup();
      reject(err);
    });

    archive.pipe(output);
    for (const item of items) {
      archive.file(item.path, { name: item.filename });
    }
    archive.finalize();
  });
}

export async function processImageJob({
  action,
  files,
  probes,
  options,
  outputDir,
  config,
  signal,
  updateProgress,
}) {
  const isBatch = files.length > 1;
  const processed = [];
  const usedNames = new Set();

  let targetFormat = null;
  let quality = 82;
  let operation = 'resize';
  let unit = 'px';
  let width = null;
  let height = null;
  let percent = null;
  let widthPercent = null;
  let heightPercent = null;
  let aspectRatio = null;
  let cropX = null;
  let cropY = null;
  let cropWidth = null;
  let cropHeight = null;
  let positionKey = 'center';
  let sharpPosition = 'centre';
  let keepAspectRatio = true;
  let withoutEnlargement = true;

  if (action === 'convert') {
    targetFormat = resolveOutputFormat(options.format || 'webp');
    quality = parseBoundedInt(options.quality, 1, 100, 82);
  } else if (action === 'resize' || action === 'crop') {
    const rawOp = String(options.operation || (action === 'crop' ? 'crop' : 'resize')).trim().toLowerCase();
    operation = action === 'crop' || rawOp === 'crop' ? 'crop' : 'resize';

    const rawUnit = String(options.unit || 'px').trim().toLowerCase();
    unit = rawUnit === 'percent' ? 'percent' : 'px';

    keepAspectRatio = parseBool(options.keepAspectRatio, true);
    withoutEnlargement = parseBool(options.withoutEnlargement, true);
    quality = parseBoundedInt(options.quality, 1, 100, 90);

    const rawPos = String(options.position || 'center').trim().toLowerCase();
    positionKey = CROP_POSITIONS[rawPos] ? rawPos : 'center';
    sharpPosition = CROP_POSITIONS[positionKey];

    const rawRatio = String(options.aspectRatio || '').trim();
    aspectRatio = CROP_ASPECT_RATIOS[rawRatio] ? rawRatio : null;

    width = parseBoundedInt(options.width, 1, 16384, null);
    height = parseBoundedInt(options.height, 1, 16384, null);
    cropX = parseBoundedInt(options.cropX, 0, 16384, null);
    cropY = parseBoundedInt(options.cropY, 0, 16384, null);
    cropWidth = parseBoundedInt(options.cropWidth, 1, 16384, null);
    cropHeight = parseBoundedInt(options.cropHeight, 1, 16384, null);

    const maxPct = operation === 'crop' ? 100 : 400;
    percent = parseBoundedFloat(options.percent, 1, maxPct, null);
    widthPercent = parseBoundedFloat(options.widthPercent, 1, maxPct, null);
    heightPercent = parseBoundedFloat(options.heightPercent, 1, maxPct, null);

    if (operation === 'resize') {
      if (unit === 'px') {
        if (!width && !height) {
          const err = new Error('Please specify a target width, height, or both');
          err.statusCode = 400;
          throw err;
        }
      } else if (keepAspectRatio) {
        if (!percent) {
          const err = new Error('Please specify a resize percentage (1-400)');
          err.statusCode = 400;
          throw err;
        }
      } else if (!widthPercent && !heightPercent && !percent) {
        const err = new Error('Please specify a width or height percentage (1-400)');
        err.statusCode = 400;
        throw err;
      }
    } else if (cropWidth && cropHeight) {
      // Exact manual crop rectangle takes precedence regardless of unit.
    } else {
      if (unit === 'px') {
        if (!width && !height && !aspectRatio) {
          const err = new Error('Please specify crop width/height or choose an aspect ratio');
          err.statusCode = 400;
          throw err;
        }
      } else if (keepAspectRatio) {
        if (!percent) {
          const err = new Error('Please specify a crop percentage (1-100)');
          err.statusCode = 400;
          throw err;
        }
      } else if (!widthPercent && !heightPercent && !percent) {
        const err = new Error('Please specify a crop width or height percentage (1-100)');
        err.statusCode = 400;
        throw err;
      }
    }
  } else if (action === 'strip-exif') {
    quality = parseBoundedInt(options.quality, 1, 100, 92);
  } else {
    const err = new Error(`Unsupported image action: ${action}`);
    err.statusCode = 400;
    throw err;
  }

  for (let i = 0; i < files.length; i += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const file = files[i];
    const probe = probes[i];
    const outFormat =
      action === 'convert'
        ? targetFormat
        : resolveOutputFormat(null, probe.format);

    const baseStem = path.basename(file.originalName, path.extname(file.originalName));
    const suffix =
      action === 'strip-exif'
        ? '-clean'
        : action === 'resize' || action === 'crop'
          ? operation === 'crop'
            ? '-cropped'
            : '-resized'
          : '';
    const rawName = sanitizeFilename(`${baseStem}${suffix}${outFormat.ext}`, `image${outFormat.ext}`);
    const filename = makeUniqueName(rawName, usedNames);
    const outPath = path.join(outputDir, filename);

    updateProgress(
      Math.round((i / files.length) * (isBatch ? 82 : 95)),
      isBatch ? `Processing image ${i + 1}/${files.length}` : 'Processing image'
    );

    const { pipeline: initialPipeline, tempFile } = await decodeInputToSharp(
      file.path,
      probe.format,
      outputDir,
      config
    );
    let pipeline = initialPipeline;

    try {
      const { width: orientedW, height: orientedH } = getOrientedDimensions(probe);

      // Auto-rotate bakes EXIF orientation into pixels before stripping metadata.
      pipeline.rotate();

      if (action === 'resize' || action === 'crop') {
        if (operation === 'resize') {
          if (unit === 'px') {
            pipeline.resize({
              width: width || undefined,
              height: height || undefined,
              fit: keepAspectRatio ? 'inside' : 'fill',
              withoutEnlargement,
            });
          } else {
            if (!orientedW || !orientedH) {
              const err = new Error('Unable to read image dimensions for percentage resize');
              err.statusCode = 400;
              throw err;
            }
            const wPct = keepAspectRatio ? percent : (widthPercent ?? percent ?? 100);
            const hPct = keepAspectRatio ? percent : (heightPercent ?? percent ?? 100);
            const targetW = Math.max(1, Math.round((orientedW * wPct) / 100));
            const targetH = Math.max(1, Math.round((orientedH * hPct) / 100));
            pipeline.resize({
              width: targetW,
              height: targetH,
              fit: 'fill',
            });
          }
        } else if (cropWidth && cropHeight) {
          // Materialize auto-rotated image first so extract coordinates match the live preview.
          const orientedBuf = await pipeline.toBuffer();
          const actualMeta = await sharp(orientedBuf).metadata();
          const actualW = actualMeta.width || orientedW;
          const actualH = actualMeta.height || orientedH;
          if (!actualW || !actualH) {
            const err = new Error('Unable to read image dimensions for manual crop');
            err.statusCode = 400;
            throw err;
          }
          const left = Math.max(0, Math.min(actualW - 1, cropX ?? 0));
          const top = Math.max(0, Math.min(actualH - 1, cropY ?? 0));
          const extractW = Math.max(1, Math.min(actualW - left, cropWidth));
          const extractH = Math.max(1, Math.min(actualH - top, cropHeight));
          pipeline = sharp(orientedBuf).extract({ left, top, width: extractW, height: extractH });
        } else if (unit === 'px') {
          if (width || height) {
            const cropW = width || orientedW || undefined;
            const cropH = height || orientedH || undefined;
            pipeline.resize({
              width: cropW,
              height: cropH,
              fit: keepAspectRatio ? 'cover' : 'fill',
              position: sharpPosition,
            });
          } else if (aspectRatio) {
            if (!orientedW || !orientedH) {
              const err = new Error('Unable to read image dimensions for aspect ratio crop');
              err.statusCode = 400;
              throw err;
            }
            const [rw, rh] = CROP_ASPECT_RATIOS[aspectRatio];
            const targetRatio = rw / rh;
            let cropW;
            let cropH;
            if (orientedW / orientedH > targetRatio) {
              cropH = orientedH;
              cropW = Math.max(1, Math.round(orientedH * targetRatio));
            } else {
              cropW = orientedW;
              cropH = Math.max(1, Math.round(orientedW / targetRatio));
            }
            pipeline.resize({
              width: cropW,
              height: cropH,
              fit: 'cover',
              position: sharpPosition,
            });
          }
        } else {
          if (!orientedW || !orientedH) {
            const err = new Error('Unable to read image dimensions for percentage crop');
            err.statusCode = 400;
            throw err;
          }
          const wPct = keepAspectRatio ? percent : (widthPercent ?? percent ?? 100);
          const hPct = keepAspectRatio ? percent : (heightPercent ?? percent ?? 100);
          const cropW = Math.max(1, Math.min(orientedW, Math.round((orientedW * wPct) / 100)));
          const cropH = Math.max(1, Math.min(orientedH, Math.round((orientedH * hPct) / 100)));
          const { left, top } = computeCropRect(orientedW, orientedH, cropW, cropH, positionKey);
          // Materialize orientation first because sharp applies extract before rotate.
          const orientedBuf = await pipeline.toBuffer();
          pipeline = sharp(orientedBuf).extract({ left, top, width: cropW, height: cropH });
        }
      }

      // Note: sharp omits EXIF/XMP/IPTC metadata by default when withMetadata() is not called.
      await writeWithFormat(pipeline, outFormat, quality, outPath, outputDir);
      const stat = await fsp.stat(outPath);
      processed.push({
        path: outPath,
        filename,
        mimeType: outFormat.mime,
        size: stat.size,
      });
    } finally {
      if (tempFile) {
        await fsp.rm(tempFile, { force: true }).catch(() => {});
      }
    }

    updateProgress(
      Math.round(((i + 1) / files.length) * (isBatch ? 82 : 95)),
      isBatch ? `Processed ${i + 1}/${files.length}` : 'Finalizing image'
    );
  }

  if (!isBatch) {
    const single = processed[0];
    return {
      outputPath: single.path,
      filename: single.filename,
      mimeType: single.mimeType,
      size: single.size,
      kind: 'image',
      meta: { count: 1, action },
    };
  }

  updateProgress(86, 'Creating ZIP archive');
  const zipFilename = sanitizeFilename(`media-images-${action}.zip`, 'media-images.zip');
  const zipPath = path.join(outputDir, zipFilename);
  await createZipArchive(processed, zipPath, signal);

  for (const item of processed) {
    await fsp.rm(item.path, { force: true }).catch(() => {});
  }

  const stat = await fsp.stat(zipPath);
  return {
    outputPath: zipPath,
    filename: zipFilename,
    mimeType: 'application/zip',
    size: stat.size,
    kind: 'archive',
    meta: { count: processed.length, action },
  };
}
