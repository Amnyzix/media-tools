import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { extractImageMetadata } from './exifParser.js';

const execFileAsync = promisify(execFile);

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const AUDIO_MP4_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ']);
const VIDEO_MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'qt  ',
  '3gp4',
  '3gp5',
  '3gp6',
  '3g2a',
  'dash',
  'f4v ',
]);

export class MediaValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'MediaValidationError';
    this.statusCode = statusCode;
  }
}

export async function readHeaderBytes(filePath, length = 64) {
  const fh = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function isMpegAudioSync(buf) {
  if (buf.length < 3) return false;
  if (buf[0] !== 0xff) return false;
  // MPEG ADTS/MP3 frame sync: top 11 bits set (0xFFE)
  if ((buf[1] & 0xe0) !== 0xe0) return false;
  const layer = (buf[1] >> 1) & 0x03;
  // Exclude layer 0 (reserved)
  return layer !== 0;
}

export async function detectMagicType(filePath) {
  const buf = await readHeaderBytes(filePath, 64);
  if (buf.length < 4) {
    return null;
  }

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', format: 'jpeg' };
  }

  // PNG
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { kind: 'image', format: 'png' };
  }

  // GIF
  const ascii6 = buf.subarray(0, 6).toString('ascii');
  if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') {
    return { kind: 'image', format: 'gif' };
  }

  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return { kind: 'image', format: 'bmp' };
  }

  // TIFF
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return { kind: 'image', format: 'tiff' };
  }

  // RIFF containers: WebP, WAV, AVI
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    const form = buf.subarray(8, 12).toString('ascii');
    if (form === 'WEBP') return { kind: 'image', format: 'webp' };
    if (form === 'WAVE') return { kind: 'audio', format: 'wav' };
    if (form === 'AVI ') return { kind: 'video', format: 'avi' };
  }

  // ISO BMFF (ftyp): AVIF, HEIC/HEIF, M4A, MP4, MOV
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const major = buf.subarray(8, 12).toString('ascii');
    const brands = [major];
    const maxCompat = Math.min(buf.length, 48);
    for (let offset = 16; offset + 4 <= maxCompat; offset += 4) {
      brands.push(buf.subarray(offset, offset + 4).toString('ascii'));
    }

    if (brands.some((b) => AVIF_BRANDS.has(b))) {
      return { kind: 'image', format: 'avif' };
    }
    if (brands.some((b) => HEIF_BRANDS.has(b))) {
      return { kind: 'image', format: 'heic' };
    }
    if (AUDIO_MP4_BRANDS.has(major)) {
      return { kind: 'audio', format: 'm4a' };
    }
    if (brands.some((b) => VIDEO_MP4_BRANDS.has(b))) {
      return { kind: 'video', format: 'mp4' };
    }
    return { kind: 'container', format: 'bmff' };
  }

  // FLAC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { kind: 'audio', format: 'flac' };
  }

  // OGG (audio or video, disambiguated by ffprobe)
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { kind: 'container', format: 'ogg' };
  }

  // Matroska / WebM
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { kind: 'container', format: 'matroska' };
  }

  // MP3 (ID3 tag or raw MPEG frame sync)
  if (buf.subarray(0, 3).toString('ascii') === 'ID3' || isMpegAudioSync(buf)) {
    return { kind: 'audio', format: 'mp3' };
  }

  // FLV
  if (buf.subarray(0, 3).toString('ascii') === 'FLV') {
    return { kind: 'video', format: 'flv' };
  }

  // MPEG-TS sync byte at 0 (weak check, verified by ffprobe)
  if (buf[0] === 0x47 && buf.length >= 16) {
    return { kind: 'container', format: 'mpegts' };
  }

  return null;
}

function parseFrameRate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
}

export async function runFfprobe(filePath, config) {
  try {
    const { stdout } = await execFileAsync(
      config.ffprobeBin,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { maxBuffer: 4 * 1024 * 1024 }
    );
    return JSON.parse(stdout);
  } catch (err) {
    throw new MediaValidationError(
      `Unable to inspect media file with ffprobe: ${err.stderr?.trim() || err.message}`,
      400
    );
  }
}

export async function probeImage(filePath, config) {
  const magic = await detectMagicType(filePath);
  if (!magic || magic.kind !== 'image') {
    throw new MediaValidationError('File is not a supported image format', 400);
  }

  const stat = await fs.stat(filePath);

  try {
    const meta = await sharp(filePath).metadata();
    const metadata = extractImageMetadata(meta);
    return {
      kind: 'image',
      format: meta.format || magic.format,
      width: meta.width || null,
      height: meta.height || null,
      hasExif: metadata.hasAny,
      metadata,
      orientation: meta.orientation || 1,
      size: stat.size,
      duration: null,
      hasAudio: false,
      hasVideo: false,
    };
  } catch (sharpErr) {
    if (magic.format === 'heic') {
      try {
        const probe = await runFfprobe(filePath, config);
        const videoStream = (probe.streams || []).find((s) => s.codec_type === 'video');
        if (videoStream && videoStream.width && videoStream.height) {
          return {
            kind: 'image',
            format: 'heic',
            width: videoStream.width,
            height: videoStream.height,
            hasExif: false,
            orientation: 1,
            size: stat.size,
            duration: null,
            hasAudio: false,
            hasVideo: false,
          };
        }
      } catch {
        // Fall through to error.
      }
    }
    throw new MediaValidationError(`Invalid or corrupted image file: ${sharpErr.message}`, 400);
  }
}

export async function probeMedia(filePath, config) {
  const magic = await detectMagicType(filePath);
  if (!magic) {
    throw new MediaValidationError('Unrecognized or unsupported media file format', 400);
  }
  if (magic.kind === 'image' && magic.format !== 'gif') {
    return probeImage(filePath, config);
  }

  const stat = await fs.stat(filePath);
  const data = await runFfprobe(filePath, config);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const format = data.format || {};

  // Ignore attached picture streams (e.g. MP3 album art) when classifying video.
  const videoStream = streams.find(
    (s) => s.codec_type === 'video' && !s.disposition?.attached_pic
  );
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream && !audioStream) {
    throw new MediaValidationError('File does not contain any valid audio or video streams', 400);
  }

  const durationRaw = Number(format.duration ?? videoStream?.duration ?? audioStream?.duration ?? 0);
  const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0;
  const bitRateRaw = Number(format.bit_rate || 0);
  const kind = videoStream ? 'video' : 'audio';

  return {
    kind,
    format: String(format.format_name || magic.format).split(',')[0],
    duration: Number(duration.toFixed(3)),
    bitrate: Number.isFinite(bitRateRaw) && bitRateRaw > 0 ? bitRateRaw : null,
    size: stat.size,
    width: videoStream?.width || null,
    height: videoStream?.height || null,
    fps: videoStream ? parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate) : null,
    videoCodec: videoStream?.codec_name || null,
    audioCodec: audioStream?.codec_name || null,
    audioBitrate: audioStream?.bit_rate ? Number(audioStream.bit_rate) : null,
    sampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : null,
    channels: audioStream?.channels || null,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
  };
}

export async function validateUploadedFiles(files, expectedCategory, config) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new MediaValidationError('No file provided', 400);
  }

  const probes = [];
  for (const file of files) {
    if (file.size === 0) {
      throw new MediaValidationError(`Uploaded file "${file.originalName}" is empty`, 400);
    }

    if (expectedCategory === 'image') {
      const info = await probeImage(file.path, config);
      probes.push(info);
    } else if (expectedCategory === 'audio') {
      const info = await probeMedia(file.path, config);
      if (!info.hasAudio) {
        throw new MediaValidationError(
          `File "${file.originalName}" does not contain an audio stream`,
          400
        );
      }
      probes.push(info);
    } else if (expectedCategory === 'audio-extract') {
      const info = await probeMedia(file.path, config);
      if (!info.hasAudio) {
        throw new MediaValidationError(
          `File "${file.originalName}" does not contain an extractable audio track`,
          400
        );
      }
      probes.push(info);
    } else if (expectedCategory === 'video') {
      const info = await probeMedia(file.path, config);
      if (!info.hasVideo) {
        throw new MediaValidationError(
          `File "${file.originalName}" does not contain a video stream`,
          400
        );
      }
      probes.push(info);
    } else {
      throw new MediaValidationError(`Unknown validation category: ${expectedCategory}`, 400);
    }
  }

  return probes;
}
