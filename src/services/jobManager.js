import crypto from 'node:crypto';
import { isAbortError } from './ffmpegRunner.js';

const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled']);
const METADATA_RETENTION_MS = 10 * 60 * 1000;

export class JobManager {
  constructor({ storage, videoConcurrency = 1, mediaConcurrency = 2 }) {
    this.storage = storage;
    this.limits = {
      video: Math.max(1, videoConcurrency),
      media: Math.max(1, mediaConcurrency),
    };
    this.queues = {
      video: [],
      media: [],
    };
    this.running = {
      video: 0,
      media: 0,
    };
    this.jobs = new Map();
    this.pruneTimer = setInterval(() => this.pruneOldMetadata(), 60 * 1000);
    if (typeof this.pruneTimer.unref === 'function') {
      this.pruneTimer.unref();
    }
  }

  getActiveJobIds() {
    const active = new Set();
    for (const [id, job] of this.jobs.entries()) {
      if (job.status === 'queued' || job.status === 'running') {
        active.add(id);
      } else if (job.status === 'completed' && !job.downloaded) {
        active.add(id);
      }
    }
    return active;
  }

  getQueueStats() {
    return {
      video: { running: this.running.video, queued: this.queues.video.length, concurrency: this.limits.video },
      media: { running: this.running.media, queued: this.queues.media.length, concurrency: this.limits.media },
    };
  }

  serializeJob(job) {
    return {
      id: job.id,
      queue: job.queue,
      pole: job.pole,
      action: job.action,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      queuePosition: job.status === 'queued' ? this.getQueuePosition(job.id) : 0,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      hwaccelUsed: job.hwaccelUsed || null,
      downloaded: Boolean(job.downloaded),
      error: job.error || null,
      result: job.result
        ? {
            filename: job.result.filename,
            mimeType: job.result.mimeType,
            size: job.result.size,
            kind: job.result.kind || null,
            meta: job.result.meta || null,
            downloadUrl: `/api/jobs/${job.id}/download`,
          }
        : null,
    };
  }

  getQueuePosition(jobId) {
    for (const name of ['video', 'media']) {
      const idx = this.queues[name].indexOf(jobId);
      if (idx !== -1) {
        return idx + 1;
      }
    }
    return 0;
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  enqueue({ id = crypto.randomUUID(), queue = 'media', pole, action, inputSize = 0, runner }) {
    const queueName = queue === 'video' ? 'video' : 'media';
    const now = new Date().toISOString();

    const job = {
      id,
      queue: queueName,
      pole,
      action,
      status: 'queued',
      progress: 0,
      stage: 'Queued',
      inputSize,
      createdAt: now,
      updatedAt: now,
      hwaccelUsed: null,
      downloaded: false,
      result: null,
      error: null,
      runner,
      abortController: new AbortController(),
      sseClients: new Set(),
      finishedAtMs: null,
    };

    this.jobs.set(id, job);
    this.queues[queueName].push(id);
    this.emit(job, 'status');
    this.pump(queueName);
    return job;
  }

  pump(queueName) {
    while (
      this.running[queueName] < this.limits[queueName] &&
      this.queues[queueName].length > 0
    ) {
      const nextId = this.queues[queueName].shift();
      const job = this.jobs.get(nextId);
      if (!job || job.status !== 'queued') {
        continue;
      }
      this.emitQueuePositions(queueName);
      this.runJob(job, queueName);
    }
  }

  emitQueuePositions(queueName) {
    for (const jobId of this.queues[queueName]) {
      const queuedJob = this.jobs.get(jobId);
      if (queuedJob && queuedJob.status === 'queued') {
        this.emit(queuedJob, 'status');
      }
    }
  }

  async runJob(job, queueName) {
    this.running[queueName] += 1;
    job.status = 'running';
    job.stage = 'Starting';
    job.updatedAt = new Date().toISOString();
    this.emit(job, 'status');

    const updateProgress = (percent, stage) => {
      if (TERMINAL_STATES.has(job.status)) return;
      const clamped = Math.max(0, Math.min(99, Math.round(percent)));
      const changed = clamped !== job.progress || (stage && stage !== job.stage);
      job.progress = clamped;
      if (stage) job.stage = stage;
      if (changed) {
        job.updatedAt = new Date().toISOString();
        this.emit(job, 'progress');
      }
    };

    const setHwAccel = (value) => {
      job.hwaccelUsed = value;
      job.updatedAt = new Date().toISOString();
      this.emit(job, 'status');
    };

    try {
      const result = await job.runner({
        signal: job.abortController.signal,
        updateProgress,
        setHwAccel,
      });

      if (job.abortController.signal.aborted || job.status === 'cancelled') {
        job.status = 'cancelled';
        job.stage = 'Cancelled';
        job.finishedAtMs = Date.now();
        job.updatedAt = new Date().toISOString();
        await this.storage.removeJobDir(job.id);
        this.emit(job, 'cancelled');
      } else {
        job.status = 'completed';
        job.progress = 100;
        job.stage = 'Completed';
        job.result = result;
        job.finishedAtMs = Date.now();
        job.updatedAt = new Date().toISOString();
        this.emit(job, 'completed');
      }
    } catch (err) {
      await this.storage.removeJobDir(job.id);
      if (isAbortError(err) || job.abortController.signal.aborted || job.status === 'cancelled') {
        job.status = 'cancelled';
        job.stage = 'Cancelled';
        job.error = null;
        job.finishedAtMs = Date.now();
        job.updatedAt = new Date().toISOString();
        this.emit(job, 'cancelled');
      } else {
        job.status = 'failed';
        job.stage = 'Failed';
        job.error = err.message || 'Processing failed';
        job.finishedAtMs = Date.now();
        job.updatedAt = new Date().toISOString();
        this.emit(job, 'failed');
      }
    } finally {
      this.closeSseClients(job);
      this.running[queueName] = Math.max(0, this.running[queueName] - 1);
      this.pump(queueName);
    }
  }

  async cancelOrDelete(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { found: false };
    }

    if (job.status === 'queued') {
      const queueArr = this.queues[job.queue];
      const idx = queueArr.indexOf(jobId);
      if (idx !== -1) {
        queueArr.splice(idx, 1);
        this.emitQueuePositions(job.queue);
      }
      job.status = 'cancelled';
      job.stage = 'Cancelled';
      job.finishedAtMs = Date.now();
      job.updatedAt = new Date().toISOString();
      job.abortController.abort();
      await this.storage.removeJobDir(jobId);
      this.emit(job, 'cancelled');
      this.closeSseClients(job);
      return { found: true, action: 'cancelled' };
    }

    if (job.status === 'running') {
      job.status = 'cancelled';
      job.stage = 'Cancelling';
      job.updatedAt = new Date().toISOString();
      job.abortController.abort();
      this.emit(job, 'status');
      return { found: true, action: 'cancelling' };
    }

    await this.storage.removeJobDir(jobId);
    job.downloaded = true;
    job.result = null;
    this.jobs.delete(jobId);
    return { found: true, action: 'deleted' };
  }

  async markDownloaded(jobId) {
    const job = this.jobs.get(jobId);
    await this.storage.removeJobDir(jobId);
    if (job) {
      job.downloaded = true;
      job.result = null;
      job.finishedAtMs = Date.now();
      job.updatedAt = new Date().toISOString();
    }
  }

  attachSse(jobId, res) {
    const job = this.jobs.get(jobId);
    if (!job) {
      return false;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const sendSnapshot = (eventName) => {
      try {
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(this.serializeJob(job))}\n\n`);
      } catch {
        // Client disconnected.
      }
    };

    const initialEvent = TERMINAL_STATES.has(job.status) ? job.status : 'status';
    sendSnapshot(initialEvent);

    if (TERMINAL_STATES.has(job.status)) {
      res.end();
      return true;
    }

    const heartbeat = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 15000);
    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    const client = { res, heartbeat };
    job.sseClients.add(client);

    res.on('close', () => {
      clearInterval(heartbeat);
      job.sseClients.delete(client);
    });

    return true;
  }

  emit(job, eventName) {
    if (!job.sseClients || job.sseClients.size === 0) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(this.serializeJob(job))}\n\n`;
    for (const client of job.sseClients) {
      try {
        client.res.write(payload);
      } catch {
        clearInterval(client.heartbeat);
        job.sseClients.delete(client);
      }
    }
  }

  closeSseClients(job) {
    if (!job.sseClients) return;
    for (const client of job.sseClients) {
      clearInterval(client.heartbeat);
      try {
        client.res.end();
      } catch {
        // Ignore.
      }
    }
    job.sseClients.clear();
  }

  pruneOldMetadata() {
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (TERMINAL_STATES.has(job.status) && job.finishedAtMs) {
        if (now - job.finishedAtMs > METADATA_RETENTION_MS) {
          this.storage.removeJobDir(id).catch(() => {});
          this.jobs.delete(id);
        }
      }
    }
  }

  async shutdown() {
    clearInterval(this.pruneTimer);
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        job.status = 'cancelled';
        job.abortController.abort();
      }
      this.closeSseClients(job);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    await this.storage.sweepAll();
  }
}
