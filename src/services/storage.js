import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sanitizeFilename(rawName, fallback = 'file') {
  const base = path.basename(String(rawName || '')).normalize('NFKC');
  const stripped = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripped || stripped === '.' || stripped === '..') {
    return fallback;
  }

  const ext = path.extname(stripped).slice(0, 16);
  const stem = path.basename(stripped, ext).slice(0, Math.max(1, 120 - ext.length));
  const cleanStem = stem.replace(/^\.+/, '').trim() || fallback;
  return `${cleanStem}${ext}`;
}

export function isValidJobId(jobId) {
  return typeof jobId === 'string' && UUID_REGEX.test(jobId);
}

export class StorageService {
  constructor(config) {
    this.tempDir = path.resolve(config.tempDir);
    this.ttlMs = Math.max(1, config.jobTtlMinutes) * 60 * 1000;
    this.sweeperTimer = null;
  }

  async init() {
    await fs.mkdir(this.tempDir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.tempDir, 0o700);
    await this.sweepAll();
  }

  resolveJobDir(jobId) {
    if (!isValidJobId(jobId)) {
      throw new Error('Invalid job identifier');
    }
    const target = path.resolve(this.tempDir, jobId);
    if (!target.startsWith(`${this.tempDir}${path.sep}`)) {
      throw new Error('Unsafe job directory path');
    }
    return target;
  }

  async createJobDir(jobId = crypto.randomUUID()) {
    const jobDir = this.resolveJobDir(jobId);
    const inputDir = path.join(jobDir, 'in');
    const outputDir = path.join(jobDir, 'out');
    await fs.mkdir(inputDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
    await fs.chmod(jobDir, 0o700);
    return { jobId, jobDir, inputDir, outputDir };
  }

  async removeJobDir(jobId) {
    if (!isValidJobId(jobId)) {
      return;
    }
    const jobDir = this.resolveJobDir(jobId);
    await fs.rm(jobDir, { recursive: true, force: true });
  }

  async removeFile(filePath) {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(`${this.tempDir}${path.sep}`)) {
      return;
    }
    await fs.rm(resolved, { force: true });
  }

  async copyFileToJobInput(srcPath, destInputDir, originalName) {
    const safeName = sanitizeFilename(originalName, 'input');
    const uniqueName = `${crypto.randomUUID().slice(0, 8)}-${safeName}`;
    const destPath = path.join(destInputDir, uniqueName);
    try {
      await fs.link(srcPath, destPath);
    } catch {
      await fs.copyFile(srcPath, destPath);
    }
    const stat = await fs.stat(destPath);
    return {
      path: destPath,
      originalName: safeName,
      size: stat.size,
    };
  }

  async sweepAll() {
    let entries;
    try {
      entries = await fs.readdir(this.tempDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    let removed = 0;
    for (const entry of entries) {
      const target = path.resolve(this.tempDir, entry.name);
      if (!target.startsWith(`${this.tempDir}${path.sep}`)) {
        continue;
      }
      await fs.rm(target, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }

  async sweepExpired(activeJobIds = new Set(), ttlMs = this.ttlMs) {
    let entries;
    try {
      entries = await fs.readdir(this.tempDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    const now = Date.now();
    let removed = 0;

    for (const entry of entries) {
      if (activeJobIds.has(entry.name)) {
        continue;
      }
      const target = path.resolve(this.tempDir, entry.name);
      if (!target.startsWith(`${this.tempDir}${path.sep}`)) {
        continue;
      }
      try {
        const stat = await fs.stat(target);
        if (now - stat.mtimeMs >= ttlMs) {
          await fs.rm(target, { recursive: true, force: true });
          removed += 1;
        }
      } catch {
        // Entry disappeared concurrently.
      }
    }
    return removed;
  }

  startSweeper(getActiveJobIds, intervalMs = 5 * 60 * 1000) {
    this.stopSweeper();
    this.sweeperTimer = setInterval(() => {
      const active = typeof getActiveJobIds === 'function' ? getActiveJobIds() : new Set();
      this.sweepExpired(active).catch((err) => {
        console.error('[storage] TTL sweep failed:', err.message);
      });
    }, intervalMs);
    if (typeof this.sweeperTimer.unref === 'function') {
      this.sweeperTimer.unref();
    }
  }

  stopSweeper() {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
  }
}
