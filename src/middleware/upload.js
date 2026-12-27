import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Busboy from 'busboy';
import { sanitizeFilename } from '../services/storage.js';

export class UploadError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'UploadError';
    this.statusCode = statusCode;
  }
}

export async function parseStreamingUpload(req, { storage, config, maxFiles = 1 }) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw new UploadError('Expected multipart/form-data upload', 400);
  }

  const dirs = await storage.createJobDir();
  const fields = {};
  const files = [];
  const fileWritePromises = [];
  const activeStreams = new Set();

  let settled = false;
  let totalBytes = 0;
  let rejectedError = null;

  const cleanup = async () => {
    for (const ws of activeStreams) {
      ws.destroy();
    }
    activeStreams.clear();
    await storage.removeJobDir(dirs.jobId);
  };

  return new Promise((resolve, reject) => {
    const fail = async (err) => {
      if (settled) return;
      settled = true;
      rejectedError = err;
      try {
        req.unpipe(bb);
      } catch {
        // Ignore unpipe errors.
      }
      bb.destroy();
      await cleanup();
      reject(err);
    };

    const bb = Busboy({
      headers: req.headers,
      defParamCharset: 'utf8',
      limits: {
        fileSize: config.maxFileSizeBytes,
        files: maxFiles,
        fields: 40,
        fieldSize: 64 * 1024,
      },
    });

    req.once('aborted', () => {
      if (!settled) {
        fail(new UploadError('Upload was aborted by the client', 499));
      }
    });

    bb.on('field', (name, value) => {
      if (rejectedError) return;
      fields[name] = value;
    });

    bb.on('file', (fieldName, stream, info) => {
      if (rejectedError) {
        stream.resume();
        return;
      }

      const originalName = sanitizeFilename(info.filename || fieldName, 'upload');
      const diskName = `${crypto.randomUUID().slice(0, 8)}-${originalName}`;
      const filePath = path.join(dirs.inputDir, diskName);
      const ws = fs.createWriteStream(filePath, { mode: 0o600 });
      activeStreams.add(ws);

      let fileSize = 0;
      let limitHit = false;

      const writeDone = new Promise((resWrite, rejWrite) => {
        ws.on('finish', () => {
          activeStreams.delete(ws);
          if (limitHit || rejectedError) {
            resWrite();
            return;
          }
          files.push({
            fieldName,
            path: filePath,
            originalName,
            mimeType: info.mimeType || 'application/octet-stream',
            size: fileSize,
          });
          resWrite();
        });
        ws.on('error', (err) => {
          activeStreams.delete(ws);
          rejWrite(err);
        });
      });
      fileWritePromises.push(writeDone);

      stream.on('data', (chunk) => {
        fileSize += chunk.length;
        totalBytes += chunk.length;
        if (totalBytes > config.maxFileSizeBytes * Math.min(maxFiles, 20) && maxFiles > 1) {
          limitHit = true;
          stream.resume();
          fail(new UploadError(`Batch upload exceeds allowed limit`, 413));
        }
      });

      stream.on('limit', () => {
        limitHit = true;
        stream.resume();
        fail(
          new UploadError(
            `File exceeds the maximum allowed size of ${config.maxFileSizeMb} MB`,
            413
          )
        );
      });

      stream.on('error', (err) => {
        fail(new UploadError(`Upload stream error: ${err.message}`, 400));
      });

      stream.pipe(ws);
    });

    bb.on('filesLimit', () => {
      fail(new UploadError(`Too many files uploaded (max ${maxFiles})`, 400));
    });

    bb.on('error', (err) => {
      fail(new UploadError(`Malformed upload payload: ${err.message}`, 400));
    });

    bb.on('finish', async () => {
      if (settled || rejectedError) return;
      try {
        await Promise.all(fileWritePromises);
        if (rejectedError) return;
        settled = true;
        resolve({ ...dirs, fields, files });
      } catch (err) {
        await fail(new UploadError(`Failed to write uploaded file: ${err.message}`, 500));
      }
    });

    req.pipe(bb);
  });
}
