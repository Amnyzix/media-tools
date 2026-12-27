import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { securityHeaders } from './middleware/security.js';
import { createHealthRouter } from './routes/health.js';
import { createJobsRouter } from './routes/jobs.js';
import { createProbeRouter } from './routes/probe.js';
import { HwAccelService } from './services/hwaccel.js';
import { JobManager } from './services/jobManager.js';
import { StorageService } from './services/storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

function readPackageVersion() {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
    return JSON.parse(raw).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function readAssetManifest() {
  try {
    const raw = fs.readFileSync(
      path.join(publicDir, 'assets', 'asset-manifest.json'),
      'utf8'
    );
    return JSON.parse(raw);
  } catch {
    return { version: 'dev', files: {} };
  }
}

function renderTemplateWithHash(template, assetHash) {
  return template.replaceAll('__ASSET_HASH__', assetHash);
}

export async function createApp(config) {
  const storage = new StorageService(config);
  await storage.init();

  const hwaccel = new HwAccelService(config);
  await hwaccel.detect();

  const jobManager = new JobManager({
    storage,
    videoConcurrency: config.videoConcurrency,
    mediaConcurrency: config.mediaConcurrency,
  });

  storage.startSweeper(() => jobManager.getActiveJobIds());

  const version = readPackageVersion();
  const assetManifest = readAssetManifest();
  const assetHash = assetManifest.version || 'dev';

  const indexPath = path.join(publicDir, 'index.html');
  const swPath = path.join(publicDir, 'sw.js');

  const indexTemplate = fs.existsSync(indexPath)
    ? fs.readFileSync(indexPath, 'utf8')
    : '<!doctype html><html><body>Media Local Suite</body></html>';
  const swTemplate = fs.existsSync(swPath) ? fs.readFileSync(swPath, 'utf8') : '';

  const renderedIndex = renderTemplateWithHash(indexTemplate, assetHash);
  const renderedSw = renderTemplateWithHash(swTemplate, assetHash);

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '256kb' }));

  app.use('/api', createHealthRouter({ config, jobManager, hwaccel, version }));
  app.use('/api', createProbeRouter({ config, storage, jobManager }));
  app.use('/api', createJobsRouter({ config, storage, jobManager, hwaccel }));

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(renderedSw);
  });

  app.get('/assets/asset-manifest.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(assetManifest);
  });

  app.use(
    `/assets/${assetHash}`,
    express.static(path.join(publicDir, 'assets'), {
      maxAge: '365d',
      immutable: true,
      index: false,
    })
  );

  app.use(
    '/assets',
    express.static(path.join(publicDir, 'assets'), {
      maxAge: 0,
      index: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-cache');
      },
    })
  );

  app.use(
    '/icons',
    express.static(path.join(publicDir, 'icons'), {
      maxAge: '7d',
      index: false,
    })
  );

  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(publicDir, 'manifest.webmanifest'));
  });

  app.get(['/', '/index.html'], (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(renderedIndex);
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err, _req, res, _next) => {
    const statusCode = Number(err.statusCode) || 500;
    if (statusCode >= 500) {
      console.error('[server] Error:', err);
    }
    res.status(statusCode).json({
      error: statusCode >= 500 ? 'Internal server error' : err.message || 'Request failed',
    });
  });

  const shutdown = async () => {
    storage.stopSweeper();
    await jobManager.shutdown();
  };

  return { app, storage, jobManager, hwaccel, shutdown };
}
