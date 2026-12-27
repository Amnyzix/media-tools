import fsp from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpegRunner.js';
import { sanitizeFilename } from './storage.js';
import { validateSegment } from './timecode.js';

const AUDIO_FORMATS = {
  mp3: {
    ext: '.mp3',
    mime: 'audio/mpeg',
    lossless: false,
    codecArgs: ['-c:a', 'libmp3lame'],
    extraArgs: [],
  },
  wav: {
    ext: '.wav',
    mime: 'audio/wav',
    lossless: true,
    codecArgs: ['-c:a', 'pcm_s16le'],
    extraArgs: [],
  },
  flac: {
    ext: '.flac',
    mime: 'audio/flac',
    lossless: true,
    codecArgs: ['-c:a', 'flac'],
    extraArgs: [],
  },
  ogg: {
    ext: '.ogg',
    mime: 'audio/ogg',
    lossless: false,
    codecArgs: ['-c:a', 'libvorbis'],
    extraArgs: [],
  },
  m4a: {
    ext: '.m4a',
    mime: 'audio/mp4',
    lossless: false,
    codecArgs: ['-c:a', 'aac'],
    extraArgs: ['-movflags', '+faststart'],
  },
  opus: {
    ext: '.opus',
    mime: 'audio/opus',
    lossless: false,
    codecArgs: ['-c:a', 'libopus'],
    extraArgs: [],
  },
};

const ALLOWED_BITRATES = new Set(['64k', '96k', '128k', '160k', '192k', '256k', '320k']);

function resolveAudioFormat(rawFormat, fallback = 'mp3') {
  const key = String(rawFormat || fallback).trim().toLowerCase();
  if (!AUDIO_FORMATS[key]) {
    const err = new Error(`Unsupported audio format: ${rawFormat}`);
    err.statusCode = 400;
    throw err;
  }
  return { key, ...AUDIO_FORMATS[key] };
}

function resolveBitrate(rawBitrate, format) {
  if (format.lossless) return null;
  const val = String(rawBitrate || '192k').trim().toLowerCase();
  if (ALLOWED_BITRATES.has(val)) return val;
  if (/^\d{2,3}$/.test(val)) {
    const withK = `${val}k`;
    if (ALLOWED_BITRATES.has(withK)) return withK;
  }
  return '192k';
}

function inferSourceAudioFormat(probe) {
  const codec = String(probe.audioCodec || '').toLowerCase();
  if (codec.includes('mp3')) return 'mp3';
  if (codec.includes('flac')) return 'flac';
  if (codec.includes('opus')) return 'opus';
  if (codec.includes('vorbis')) return 'ogg';
  if (codec.includes('aac')) return 'm4a';
  if (codec.includes('pcm')) return 'wav';
  return 'mp3';
}

export async function processAudioJob({
  action,
  files,
  probes,
  options,
  outputDir,
  config,
  signal,
  updateProgress,
}) {
  const file = files[0];
  const probe = probes[0];
  const baseStem = path.basename(file.originalName, path.extname(file.originalName));

  if (action === 'convert' || action === 'extract') {
    const format = resolveAudioFormat(options.format || 'mp3');
    const bitrate = resolveBitrate(options.bitrate, format);
    const suffix = action === 'extract' ? '-audio' : '';
    const filename = sanitizeFilename(`${baseStem}${suffix}${format.ext}`, `output${format.ext}`);
    const outPath = path.join(outputDir, filename);

    const args = ['-y', '-i', file.path, '-vn', ...format.codecArgs];
    if (bitrate) {
      args.push('-b:a', bitrate);
    }
    args.push(...format.extraArgs, outPath);

    updateProgress(0, action === 'extract' ? 'Extracting audio track' : 'Converting audio');

    await runFfmpeg({
      ffmpegBin: config.ffmpegBin,
      args,
      durationSec: probe.duration,
      progressStart: 0,
      progressEnd: 99,
      signal,
      onProgress: (pct) => updateProgress(pct),
    });

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType: format.mime,
      size: stat.size,
      kind: 'audio',
      meta: { format: format.key, bitrate, duration: probe.duration, action },
    };
  }

  if (action === 'trim') {
    const segment = validateSegment(options.start, options.end, probe.duration, {
      required: true,
    });
    const fallbackFmt = inferSourceAudioFormat(probe);
    const format = resolveAudioFormat(options.format || fallbackFmt, fallbackFmt);
    const bitrate = resolveBitrate(options.bitrate || '192k', format);
    const filename = sanitizeFilename(`${baseStem}-trim${format.ext}`, `trimmed${format.ext}`);
    const outPath = path.join(outputDir, filename);

    const args = [
      '-y',
      '-ss',
      String(segment.start),
      '-i',
      file.path,
      '-t',
      String(segment.segmentDuration),
      '-vn',
      ...format.codecArgs,
    ];
    if (bitrate) {
      args.push('-b:a', bitrate);
    }
    args.push(...format.extraArgs, outPath);

    updateProgress(0, 'Trimming audio');

    await runFfmpeg({
      ffmpegBin: config.ffmpegBin,
      args,
      durationSec: segment.segmentDuration,
      progressStart: 0,
      progressEnd: 99,
      signal,
      onProgress: (pct) => updateProgress(pct),
    });

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType: format.mime,
      size: stat.size,
      kind: 'audio',
      meta: {
        format: format.key,
        start: segment.start,
        end: segment.end,
        duration: segment.segmentDuration,
        action,
      },
    };
  }

  const err = new Error(`Unsupported audio action: ${action}`);
  err.statusCode = 400;
  throw err;
}
