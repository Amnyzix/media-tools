import os from 'node:os';
import path from 'node:path';

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function loadConfig(env = process.env) {
  const maxFileSizeMb = parsePositiveInt(env.MAX_FILE_SIZE_MB, 1024);
  const hwaccelRaw = String(env.FFMPEG_HWACCEL || 'none').trim().toLowerCase();
  const ffmpegHwaccel = hwaccelRaw === 'vaapi' ? 'vaapi' : 'none';

  return Object.freeze({
    port: parsePositiveInt(env.PORT, 3020),
    host: env.HOST || '0.0.0.0',
    nodeEnv: env.NODE_ENV || 'development',
    maxFileSizeMb,
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    maxBatchFiles: parsePositiveInt(env.MAX_BATCH_FILES, 50),
    tempDir: path.resolve(env.TEMP_DIR || path.join(os.tmpdir(), 'media-tools')),
    videoConcurrency: Math.max(1, parsePositiveInt(env.VIDEO_CONCURRENCY, 1)),
    mediaConcurrency: Math.max(1, parsePositiveInt(env.MEDIA_CONCURRENCY, 2)),
    jobTtlMinutes: parsePositiveInt(env.JOB_TTL_MINUTES, 30),
    ffmpegHwaccel,
    vaapiDevice: env.VAAPI_DEVICE || '/dev/dri/renderD128',
    ffmpegBin: env.FFMPEG_BIN || 'ffmpeg',
    ffprobeBin: env.FFPROBE_BIN || 'ffprobe',
  });
}
