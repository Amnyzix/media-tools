import { Router } from 'express';
import { parseStreamingUpload } from '../middleware/upload.js';
import { probeMedia } from '../services/mediaProbe.js';
import { isValidJobId } from '../services/storage.js';

export function createProbeRouter({ config, storage, jobManager }) {
  const router = Router();

  router.post('/probe', async (req, res, next) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();

    if (contentType.startsWith('application/json')) {
      try {
        const sourceJobId = req.body?.sourceJobId;
        if (!isValidJobId(sourceJobId)) {
          res.status(400).json({ error: 'Invalid sourceJobId' });
          return;
        }
        const sourceJob = jobManager.getJob(sourceJobId);
        if (!sourceJob || sourceJob.status !== 'completed' || !sourceJob.result || sourceJob.downloaded) {
          res.status(404).json({ error: 'Source job output is not available' });
          return;
        }
        const info = await probeMedia(sourceJob.result.outputPath, config);
        res.json({ filename: sourceJob.result.filename, ...info });
      } catch (err) {
        next(err);
      }
      return;
    }

    let upload = null;
    try {
      upload = await parseStreamingUpload(req, { storage, config, maxFiles: 1 });
      if (upload.files.length === 0) {
        res.status(400).json({ error: 'No file provided' });
        return;
      }
      const file = upload.files[0];
      const info = await probeMedia(file.path, config);
      res.json({ filename: file.originalName, ...info });
    } catch (err) {
      next(err);
    } finally {
      if (upload?.jobId) {
        await storage.removeJobDir(upload.jobId).catch(() => {});
      }
    }
  });

  return router;
}
