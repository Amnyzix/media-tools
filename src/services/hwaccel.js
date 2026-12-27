import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { promisify } from 'node:util';
import { isAbortError, runFfmpeg } from './ffmpegRunner.js';

const execFileAsync = promisify(execFile);

export class HwAccelService {
  constructor(config) {
    this.config = config;
    this.cachedStatus = null;
  }

  async detect() {
    const requested = this.config.ffmpegHwaccel;
    if (requested !== 'vaapi') {
      this.cachedStatus = {
        requested,
        active: 'cpu',
        device: null,
        available: false,
        encoders: [],
        reason: 'Hardware acceleration disabled (FFMPEG_HWACCEL=none)',
      };
      return this.cachedStatus;
    }

    const device = this.config.vaapiDevice;
    let deviceAccessible = false;
    try {
      await fs.access(device, fsConstants.R_OK | fsConstants.W_OK);
      deviceAccessible = true;
    } catch {
      deviceAccessible = false;
    }

    const encoders = [];
    if (deviceAccessible) {
      try {
        const { stdout } = await execFileAsync(
          this.config.ffmpegBin,
          ['-hide_banner', '-encoders'],
          { maxBuffer: 2 * 1024 * 1024 }
        );
        if (/\bh264_vaapi\b/.test(stdout)) encoders.push('h264_vaapi');
        if (/\bvp9_vaapi\b/.test(stdout)) encoders.push('vp9_vaapi');
        if (/\bhevc_vaapi\b/.test(stdout)) encoders.push('hevc_vaapi');
      } catch {
        // Unable to query encoders.
      }
    }

    const available = deviceAccessible && encoders.includes('h264_vaapi');
    this.cachedStatus = {
      requested,
      active: available ? 'vaapi' : 'cpu',
      device,
      available,
      encoders,
      reason: available
        ? `VAAPI ready on ${device}`
        : !deviceAccessible
          ? `VAAPI device ${device} not accessible, using CPU fallback`
          : 'h264_vaapi encoder unavailable, using CPU fallback',
    };
    return this.cachedStatus;
  }

  getStatus() {
    return (
      this.cachedStatus || {
        requested: this.config.ffmpegHwaccel,
        active: 'cpu',
        device: null,
        available: false,
        encoders: [],
        reason: 'Not initialized yet',
      }
    );
  }

  canUseVaapi(encoder = 'h264_vaapi') {
    const status = this.getStatus();
    return status.active === 'vaapi' && status.encoders.includes(encoder);
  }

  async runWithFallback({
    primaryArgs,
    fallbackArgs,
    outputPath,
    durationSec,
    progressStart = 0,
    progressEnd = 99,
    signal,
    onProgress,
    onFallback,
    runner = runFfmpeg,
    usePrimary = true,
  }) {
    if (usePrimary && Array.isArray(primaryArgs) && primaryArgs.length > 0) {
      try {
        await runner({
          ffmpegBin: this.config.ffmpegBin,
          args: primaryArgs,
          durationSec,
          progressStart,
          progressEnd,
          signal,
          onProgress,
        });
        return { hwaccelUsed: 'vaapi', fellBack: false };
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
          throw err;
        }
        console.warn(`[hwaccel] VAAPI failed, falling back to CPU: ${err.message}`);
        if (outputPath) {
          await fs.rm(outputPath, { force: true }).catch(() => {});
        }
        if (typeof onFallback === 'function') {
          onFallback(err);
        }
      }
    }

    await runner({
      ffmpegBin: this.config.ffmpegBin,
      args: fallbackArgs,
      durationSec,
      progressStart,
      progressEnd,
      signal,
      onProgress,
    });
    return { hwaccelUsed: 'cpu', fellBack: Boolean(usePrimary && primaryArgs?.length) };
  }
}
