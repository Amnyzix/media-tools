import fs from 'node:fs';
import { Router } from 'express';
import { parseStreamingUpload } from '../middleware/upload.js';
import { processAudioJob } from '../services/audioProcessor.js';
import { processImageJob } from '../services/imageProcessor.js';
import { validateUploadedFiles } from '../services/mediaProbe.js';
import { isValidJobId, sanitizeFilename } from '../services/storage.js';
import { processVideoJob } from '../services/videoProcessor.js';

const ROUTES_SPEC = {
  image: {
    convert: { queue: 'media', category: 'image', allowBatch: true },
    resize: { queue: 'media', category: 'image', allowBatch: true },
    crop: { queue: 'media', category: 'image', allowBatch: true },
    'strip-exif': { queue: 'media', category: 'image', allowBatch: true },
  },
  audio: {
    convert: { queue: 'media', category: 'audio', allowBatch: false },
    extract: { queue: 'media', category: 'audio-extract', allowBatch: false },
    trim: { queue: 'media', category: 'audio', allowBatch: false },
  },
  video: {
    convert: { queue: 'video', category: 'video', allowBatch: false },
    compress: { queue: 'video', category: 'video', allowBatch: false },
    trim: { queue: 'video', category: 'video', allowBatch: false },
    gif: { queue: 'video', category: 'video', allowBatch: false },
  },
};

function buildContentDisposition(filename) {
  const safe = sanitizeFilename(filename, 'download').replace(/["\\]/g, '_');
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(safe);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function createJobsRouter({ config, storage, jobManager, hwaccel }) {
  const router = Router();

  router.post('/jobs/:pole/:action', async (req, res, next) => {
    const pole = String(req.params.pole || '').toLowerCase();
    const action = String(req.params.action || '').toLowerCase();
    const spec = ROUTES_SPEC[pole]?.[action];

    if (!spec) {
      res.status(404).json({ error: `Unknown tool route: ${pole}/${action}` });
      return;
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    let dirs = null;
    let files = [];
    let options = {};

    try {
      if (contentType.startsWith('application/json')) {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const { sourceJobId, ...rest } = body;
        if (!isValidJobId(sourceJobId)) {
          res.status(400).json({ error: 'Invalid or missing sourceJobId for tool chaining' });
          return;
        }
        const sourceJob = jobManager.getJob(sourceJobId);
        if (!sourceJob || sourceJob.status !== 'completed' || !sourceJob.result || sourceJob.downloaded) {
          res.status(404).json({
            error: 'Source job output is no longer available on the server',
          });
          return;
        }

        dirs = await storage.createJobDir();
        const copied = await storage.copyFileToJobInput(
          sourceJob.result.outputPath,
          dirs.inputDir,
          sourceJob.result.filename
        );
        files = [copied];
        options = rest;
      } else {
        const maxFiles = spec.allowBatch ? config.maxBatchFiles : 1;
        const upload = await parseStreamingUpload(req, { storage, config, maxFiles });
        dirs = { jobId: upload.jobId, jobDir: upload.jobDir, inputDir: upload.inputDir, outputDir: upload.outputDir };
        files = upload.files;
        options = upload.fields;
      }

      const probes = await validateUploadedFiles(files, spec.category, config);
      const totalInputSize = files.reduce((sum, f) => sum + (f.size || 0), 0);

      const job = jobManager.enqueue({
        id: dirs.jobId,
        queue: spec.queue,
        pole,
        action,
        inputSize: totalInputSize,
        runner: async ({ signal, updateProgress, setHwAccel }) => {
          if (pole === 'image') {
            return processImageJob({
              action,
              files,
              probes,
              options,
              outputDir: dirs.outputDir,
              config,
              signal,
              updateProgress,
            });
          }
          if (pole === 'audio') {
            return processAudioJob({
              action,
              files,
              probes,
              options,
              outputDir: dirs.outputDir,
              config,
              signal,
              updateProgress,
            });
          }
          return processVideoJob({
            action,
            files,
            probes,
            options,
            outputDir: dirs.outputDir,
            config,
            hwaccel,
            signal,
            updateProgress,
            setHwAccel,
          });
        },
      });

      res.status(202).json({
        jobId: job.id,
        status: job.status,
        pole: job.pole,
        action: job.action,
        queue: job.queue,
        queuePosition: jobManager.getQueuePosition(job.id),
        eventsUrl: `/api/jobs/${job.id}/events`,
        downloadUrl: `/api/jobs/${job.id}/download`,
      });
    } catch (err) {
      if (dirs?.jobId) {
        await storage.removeJobDir(dirs.jobId).catch(() => {});
      }
      next(err);
    }
  });

  router.get('/jobs/:id', (req, res) => {
    const jobId = req.params.id;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier' });
      return;
    }
    const job = jobManager.getJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json(jobManager.serializeJob(job));
  });

  router.get('/jobs/:id/events', (req, res) => {
    const jobId = req.params.id;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier' });
      return;
    }
    const attached = jobManager.attachSse(jobId, res);
    if (!attached) {
      res.status(404).json({ error: 'Job not found' });
    }
  });

  router.get('/jobs/:id/preview', async (req, res) => {
    const jobId = req.params.id;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier' });
      return;
    }

    const job = jobManager.getJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    if (job.downloaded) {
      res.status(410).json({ error: 'File was already downloaded and purged from disk' });
      return;
    }
    if (
      job.status !== 'completed' ||
      !job.result ||
      !['image', 'audio', 'video'].includes(job.result.kind)
    ) {
      res.status(404).json({ error: 'Preview is not available for this job' });
      return;
    }

    const { outputPath, mimeType } = job.result;
    try {
      await fs.promises.access(outputPath, fs.constants.R_OK);
    } catch {
      res.status(410).json({ error: 'Output file is no longer available' });
      return;
    }

    res.sendFile(outputPath, {
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
        'Cache-Control': 'no-store',
      },
    }, (err) => {
      if (err && !res.headersSent) {
        console.error('[jobs] Preview sendFile error:', err.message);
        res.status(err.statusCode || 500).json({ error: 'Failed to stream preview file' });
      }
    });
  });

  router.get('/jobs/:id/download', async (req, res) => {
    const jobId = req.params.id;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier' });
      return;
    }

    const job = jobManager.getJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    if (job.downloaded) {
      res.status(410).json({ error: 'File was already downloaded and purged from disk' });
      return;
    }
    if (job.status !== 'completed' || !job.result) {
      res.status(409).json({ error: `Job is not ready for download (status: ${job.status})` });
      return;
    }

    const { outputPath, filename, mimeType, size } = job.result;
    let stat;
    try {
      stat = await fs.promises.stat(outputPath);
    } catch {
      await jobManager.markDownloaded(jobId);
      res.status(410).json({ error: 'Output file is no longer available' });
      return;
    }

    res.setHeader('Content-Type', mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size || size));
    res.setHeader('Content-Disposition', buildContentDisposition(filename));
    res.setHeader('Cache-Control', 'no-store');

    let cleaned = false;
    const purgeOnce = () => {
      if (cleaned) return;
      cleaned = true;
      jobManager.markDownloaded(jobId).catch((err) => {
        console.error('[jobs] Failed to purge downloaded job:', err.message);
      });
    };

    const stream = fs.createReadStream(outputPath);
    stream.on('error', (err) => {
      console.error('[jobs] Download stream error:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream output file' });
      } else {
        res.destroy(err);
      }
      purgeOnce();
    });

    res.on('finish', purgeOnce);
    res.on('close', () => {
      stream.destroy();
    });

    stream.pipe(res);
  });

  router.delete('/jobs/:id', async (req, res) => {
    const jobId = req.params.id;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job identifier' });
      return;
    }
    const outcome = await jobManager.cancelOrDelete(jobId);
    if (!outcome.found) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }
    res.json({ jobId, status: outcome.action });
  });

  return router;
}
