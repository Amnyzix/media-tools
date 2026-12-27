import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Router } from 'express';
import { detectHeifCapabilities } from '../services/imageProcessor.js';

const execFileAsync = promisify(execFile);

async function probeBinaryVersion(bin) {
  try {
    const { stdout } = await execFileAsync(bin, ['-version']);
    return { available: true, version: (stdout.split(/\r?\n/)[0] || '').trim() };
  } catch {
    return { available: false, version: null };
  }
}

export function createHealthRouter({ config, jobManager, hwaccel, version }) {
  const router = Router();
  let binariesCache = null;

  router.get('/health', async (_req, res) => {
    if (!binariesCache) {
      const [ffmpeg, ffprobe, heif] = await Promise.all([
        probeBinaryVersion(config.ffmpegBin),
        probeBinaryVersion(config.ffprobeBin),
        detectHeifCapabilities(),
      ]);
      binariesCache = { ffmpeg, ffprobe, heif };
    }

    const ok = binariesCache.ffmpeg.available && binariesCache.ffprobe.available;

    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      name: 'Media Local Suite',
      version,
      port: config.port,
      maxFileSizeMb: config.maxFileSizeMb,
      limits: {
        videoConcurrency: config.videoConcurrency,
        mediaConcurrency: config.mediaConcurrency,
        jobTtlMinutes: config.jobTtlMinutes,
      },
      capabilities: {
        ffmpeg: binariesCache.ffmpeg,
        ffprobe: binariesCache.ffprobe,
        hwaccel: hwaccel.getStatus(),
        heicEncode: binariesCache.heif.canEncode,
        heicDecode: binariesCache.heif.canDecode,
      },
      queues: jobManager.getQueueStats(),
    });
  });

  return router;
}
