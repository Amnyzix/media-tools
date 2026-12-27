import fsp from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpegRunner.js';
import { sanitizeFilename } from './storage.js';
import { validateSegment } from './timecode.js';

const PRESETS = {
  light: {
    crf: '28',
    vaapiQp: '28',
    scaleCpu: "scale='min(1280,iw)':-2",
    scaleVaapi: "scale='min(1280,iw)':-2,format=nv12,hwupload",
    audioBitrate: '96k',
  },
  '720p': {
    crf: '25',
    vaapiQp: '26',
    scaleCpu: "scale=-2:'min(720,ih)'",
    scaleVaapi: "scale=-2:'min(720,ih)',format=nv12,hwupload",
    audioBitrate: '128k',
  },
  '1080p': {
    crf: '23',
    vaapiQp: '24',
    scaleCpu: "scale=-2:'min(1080,ih)'",
    scaleVaapi: "scale=-2:'min(1080,ih)',format=nv12,hwupload",
    audioBitrate: '128k',
  },
};

function parseBoundedNumber(value, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function buildAudioArgs(hasAudio, codec = 'aac', bitrate = '128k') {
  if (!hasAudio) return ['-an'];
  if (codec === 'libopus') {
    return ['-c:a', 'libopus', '-b:a', bitrate];
  }
  return ['-c:a', 'aac', '-b:a', bitrate];
}

export async function processVideoJob({
  action,
  files,
  probes,
  options,
  outputDir,
  config,
  hwaccel,
  signal,
  updateProgress,
  setHwAccel,
}) {
  const file = files[0];
  const probe = probes[0];
  const baseStem = path.basename(file.originalName, path.extname(file.originalName));

  if (action === 'convert') {
    const format = String(options.format || 'mp4').trim().toLowerCase();
    if (format !== 'mp4' && format !== 'webm') {
      const err = new Error(`Unsupported video format: ${format}`);
      err.statusCode = 400;
      throw err;
    }

    const ext = `.${format}`;
    const mimeType = format === 'mp4' ? 'video/mp4' : 'video/webm';
    const filename = sanitizeFilename(`${baseStem}${ext}`, `output${ext}`);
    const outPath = path.join(outputDir, filename);

    updateProgress(0, `Converting to ${format.toUpperCase()}`);

    if (format === 'mp4') {
      const useVaapi = hwaccel.canUseVaapi('h264_vaapi');
      const primaryArgs = [
        '-y',
        '-vaapi_device',
        config.vaapiDevice,
        '-i',
        file.path,
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2',format=nv12,hwupload",
        '-c:v',
        'h264_vaapi',
        '-qp',
        '23',
        ...buildAudioArgs(probe.hasAudio, 'aac', '128k'),
        '-movflags',
        '+faststart',
        outPath,
      ];
      const fallbackArgs = [
        '-y',
        '-i',
        file.path,
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2'",
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        ...buildAudioArgs(probe.hasAudio, 'aac', '128k'),
        '-movflags',
        '+faststart',
        outPath,
      ];

      const { hwaccelUsed } = await hwaccel.runWithFallback({
        primaryArgs,
        fallbackArgs,
        outputPath: outPath,
        durationSec: probe.duration,
        progressStart: 0,
        progressEnd: 99,
        signal,
        usePrimary: useVaapi,
        onProgress: (pct) => updateProgress(pct),
        onFallback: () => updateProgress(0, 'VAAPI failed, retrying on CPU'),
      });
      setHwAccel(hwaccelUsed);
    } else {
      const useVaapi = hwaccel.canUseVaapi('vp9_vaapi');
      const primaryArgs = [
        '-y',
        '-vaapi_device',
        config.vaapiDevice,
        '-i',
        file.path,
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2',format=nv12,hwupload",
        '-c:v',
        'vp9_vaapi',
        ...buildAudioArgs(probe.hasAudio, 'libopus', '128k'),
        outPath,
      ];
      const fallbackArgs = [
        '-y',
        '-i',
        file.path,
        '-c:v',
        'libvpx-vp9',
        '-crf',
        '32',
        '-b:v',
        '0',
        '-row-mt',
        '1',
        '-deadline',
        'good',
        '-cpu-used',
        '4',
        ...buildAudioArgs(probe.hasAudio, 'libopus', '128k'),
        outPath,
      ];

      const { hwaccelUsed } = await hwaccel.runWithFallback({
        primaryArgs,
        fallbackArgs,
        outputPath: outPath,
        durationSec: probe.duration,
        progressStart: 0,
        progressEnd: 99,
        signal,
        usePrimary: useVaapi,
        onProgress: (pct) => updateProgress(pct),
        onFallback: () => updateProgress(0, 'VAAPI failed, retrying on CPU'),
      });
      setHwAccel(hwaccelUsed);
    }

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType,
      size: stat.size,
      kind: 'video',
      meta: { format, duration: probe.duration, action },
    };
  }

  if (action === 'compress') {
    const mode = String(options.mode || 'preset').trim().toLowerCase();
    const filename = sanitizeFilename(`${baseStem}-compressed.mp4`, 'compressed.mp4');
    const outPath = path.join(outputDir, filename);

    if (mode === 'target') {
      const targetMb = Number(options.targetSizeMb);
      if (!Number.isFinite(targetMb) || targetMb <= 0) {
        const err = new Error('Target size must be a positive number of MB');
        err.statusCode = 400;
        throw err;
      }
      if (!probe.duration || probe.duration <= 0) {
        const err = new Error('Cannot calculate target bitrate without a valid video duration');
        err.statusCode = 400;
        throw err;
      }

      const totalKbps = (targetMb * 8192 * 0.96) / probe.duration;
      const audioKbps = probe.hasAudio ? (totalKbps < 400 ? 64 : totalKbps < 900 ? 96 : 128) : 0;
      const videoKbps = Math.floor(totalKbps - audioKbps);

      if (videoKbps < 80) {
        const minMb = (((80 + audioKbps) * probe.duration) / (8192 * 0.96)).toFixed(2);
        const err = new Error(
          `Target size (${targetMb} MB) is too small for a ${probe.duration.toFixed(1)}s video. Minimum recommended is ${minMb} MB.`
        );
        err.statusCode = 400;
        throw err;
      }

      const passLogPrefix = path.join(outputDir, 'ffmpeg2pass');
      updateProgress(0, 'Pass 1/2: analyzing video');

      const pass1Args = [
        '-y',
        '-i',
        file.path,
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2'",
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-b:v',
        `${videoKbps}k`,
        '-pix_fmt',
        'yuv420p',
        '-pass',
        '1',
        '-passlogfile',
        passLogPrefix,
        '-an',
        '-f',
        'mp4',
        '/dev/null',
      ];

      const pass2Args = [
        '-y',
        '-i',
        file.path,
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2'",
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-b:v',
        `${videoKbps}k`,
        '-pix_fmt',
        'yuv420p',
        '-pass',
        '2',
        '-passlogfile',
        passLogPrefix,
        ...buildAudioArgs(probe.hasAudio, 'aac', `${audioKbps}k`),
        '-movflags',
        '+faststart',
        outPath,
      ];

      try {
        await runFfmpeg({
          ffmpegBin: config.ffmpegBin,
          args: pass1Args,
          durationSec: probe.duration,
          progressStart: 0,
          progressEnd: 49,
          signal,
          onProgress: (pct) => updateProgress(pct, 'Pass 1/2: analyzing video'),
        });

        updateProgress(50, 'Pass 2/2: encoding video');

        await runFfmpeg({
          ffmpegBin: config.ffmpegBin,
          args: pass2Args,
          durationSec: probe.duration,
          progressStart: 50,
          progressEnd: 99,
          signal,
          onProgress: (pct) => updateProgress(pct, 'Pass 2/2: encoding video'),
        });
      } finally {
        const entries = await fsp.readdir(outputDir).catch(() => []);
        for (const entry of entries) {
          if (entry.startsWith('ffmpeg2pass')) {
            await fsp.rm(path.join(outputDir, entry), { force: true }).catch(() => {});
          }
        }
      }

      setHwAccel('cpu');
      const stat = await fsp.stat(outPath);
      return {
        outputPath: outPath,
        filename,
        mimeType: 'video/mp4',
        size: stat.size,
        kind: 'video',
        meta: {
          mode: 'target',
          targetSizeMb: targetMb,
          videoKbps,
          audioKbps,
          duration: probe.duration,
          originalSize: file.size,
          action,
        },
      };
    }

    const presetKey = String(options.preset || '720p').trim().toLowerCase();
    const preset = PRESETS[presetKey];
    if (!preset) {
      const err = new Error(`Unsupported compression preset: ${presetKey}`);
      err.statusCode = 400;
      throw err;
    }

    const useVaapi = hwaccel.canUseVaapi('h264_vaapi');
    updateProgress(0, `Compressing (${presetKey})`);

    const primaryArgs = [
      '-y',
      '-vaapi_device',
      config.vaapiDevice,
      '-i',
      file.path,
      '-vf',
      preset.scaleVaapi,
      '-c:v',
      'h264_vaapi',
      '-qp',
      preset.vaapiQp,
      ...buildAudioArgs(probe.hasAudio, 'aac', preset.audioBitrate),
      '-movflags',
      '+faststart',
      outPath,
    ];
    const fallbackArgs = [
      '-y',
      '-i',
      file.path,
      '-vf',
      preset.scaleCpu,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      preset.crf,
      '-pix_fmt',
      'yuv420p',
      ...buildAudioArgs(probe.hasAudio, 'aac', preset.audioBitrate),
      '-movflags',
      '+faststart',
      outPath,
    ];

    const { hwaccelUsed } = await hwaccel.runWithFallback({
      primaryArgs,
      fallbackArgs,
      outputPath: outPath,
      durationSec: probe.duration,
      progressStart: 0,
      progressEnd: 99,
      signal,
      usePrimary: useVaapi,
      onProgress: (pct) => updateProgress(pct),
      onFallback: () => updateProgress(0, 'VAAPI failed, retrying on CPU'),
    });
    setHwAccel(hwaccelUsed);

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType: 'video/mp4',
      size: stat.size,
      kind: 'video',
      meta: { mode: 'preset', preset: presetKey, originalSize: file.size, duration: probe.duration, action },
    };
  }

  if (action === 'trim') {
    const segment = validateSegment(options.start, options.end, probe.duration, {
      required: true,
    });
    const mode = String(options.mode || 'fast').trim().toLowerCase() === 'precise' ? 'precise' : 'fast';
    const srcExt = path.extname(file.originalName).toLowerCase();
    const ext = mode === 'fast' && srcExt === '.webm' ? '.webm' : '.mp4';
    const mimeType = ext === '.webm' ? 'video/webm' : 'video/mp4';
    const filename = sanitizeFilename(`${baseStem}-trim${ext}`, `trimmed${ext}`);
    const outPath = path.join(outputDir, filename);

    if (mode === 'fast') {
      updateProgress(0, 'Trimming video (stream copy)');
      const args = [
        '-y',
        '-ss',
        String(segment.start),
        '-i',
        file.path,
        '-t',
        String(segment.segmentDuration),
        '-c',
        'copy',
        '-avoid_negative_ts',
        'make_zero',
      ];
      if (ext === '.mp4') {
        args.push('-movflags', '+faststart');
      }
      args.push(outPath);

      await runFfmpeg({
        ffmpegBin: config.ffmpegBin,
        args,
        durationSec: segment.segmentDuration,
        progressStart: 0,
        progressEnd: 99,
        signal,
        onProgress: (pct) => updateProgress(pct),
      });
      setHwAccel('copy');
    } else {
      updateProgress(0, 'Trimming video (precise re-encode)');
      const useVaapi = hwaccel.canUseVaapi('h264_vaapi');
      const primaryArgs = [
        '-y',
        '-vaapi_device',
        config.vaapiDevice,
        '-ss',
        String(segment.start),
        '-i',
        file.path,
        '-t',
        String(segment.segmentDuration),
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2',format=nv12,hwupload",
        '-c:v',
        'h264_vaapi',
        '-qp',
        '20',
        ...buildAudioArgs(probe.hasAudio, 'aac', '128k'),
        '-movflags',
        '+faststart',
        outPath,
      ];
      const fallbackArgs = [
        '-y',
        '-ss',
        String(segment.start),
        '-i',
        file.path,
        '-t',
        String(segment.segmentDuration),
        '-vf',
        "scale='trunc(iw/2)*2':'trunc(ih/2)*2'",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        ...buildAudioArgs(probe.hasAudio, 'aac', '128k'),
        '-movflags',
        '+faststart',
        outPath,
      ];

      const { hwaccelUsed } = await hwaccel.runWithFallback({
        primaryArgs,
        fallbackArgs,
        outputPath: outPath,
        durationSec: segment.segmentDuration,
        progressStart: 0,
        progressEnd: 99,
        signal,
        usePrimary: useVaapi,
        onProgress: (pct) => updateProgress(pct),
        onFallback: () => updateProgress(0, 'VAAPI failed, retrying on CPU'),
      });
      setHwAccel(hwaccelUsed);
    }

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType,
      size: stat.size,
      kind: 'video',
      meta: {
        mode,
        start: segment.start,
        end: segment.end,
        duration: segment.segmentDuration,
        action,
      },
    };
  }

  if (action === 'gif') {
    const fps = Math.round(parseBoundedNumber(options.fps, 5, 30, 12));
    const width = Math.round(parseBoundedNumber(options.width, 160, 1080, 480));
    const segment = validateSegment(options.start, options.end, probe.duration, {
      required: false,
    });
    const effectiveDuration = segment ? segment.segmentDuration : probe.duration;
    const filename = sanitizeFilename(`${baseStem}.gif`, 'output.gif');
    const outPath = path.join(outputDir, filename);
    const palettePath = path.join(outputDir, 'palette.png');

    const inputTrimArgs = segment ? ['-ss', String(segment.start)] : [];
    const outputTrimArgs = segment ? ['-t', String(segment.segmentDuration)] : [];

    const filterBase = `fps=${fps},scale=${width}:-1:flags=lanczos`;

    try {
      updateProgress(0, 'Pass 1/2: generating GIF palette');
      await runFfmpeg({
        ffmpegBin: config.ffmpegBin,
        args: [
          '-y',
          ...inputTrimArgs,
          '-i',
          file.path,
          ...outputTrimArgs,
          '-vf',
          `${filterBase},palettegen=stats_mode=diff`,
          palettePath,
        ],
        durationSec: effectiveDuration,
        progressStart: 0,
        progressEnd: 45,
        signal,
        onProgress: (pct) => updateProgress(pct, 'Pass 1/2: generating GIF palette'),
      });

      updateProgress(46, 'Pass 2/2: rendering optimized GIF');
      await runFfmpeg({
        ffmpegBin: config.ffmpegBin,
        args: [
          '-y',
          ...inputTrimArgs,
          '-i',
          file.path,
          '-i',
          palettePath,
          ...outputTrimArgs,
          '-lavfi',
          `${filterBase}[x];[x][1:v]paletteuse=dither=sierra2_4a`,
          outPath,
        ],
        durationSec: effectiveDuration,
        progressStart: 46,
        progressEnd: 99,
        signal,
        onProgress: (pct) => updateProgress(pct, 'Pass 2/2: rendering optimized GIF'),
      });
    } finally {
      await fsp.rm(palettePath, { force: true }).catch(() => {});
    }

    const stat = await fsp.stat(outPath);
    return {
      outputPath: outPath,
      filename,
      mimeType: 'image/gif',
      size: stat.size,
      kind: 'image',
      meta: { fps, width, duration: effectiveDuration, action },
    };
  }

  const err = new Error(`Unsupported video action: ${action}`);
  err.statusCode = 400;
  throw err;
}
