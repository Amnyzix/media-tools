import { createApp } from './app.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const { app, hwaccel, shutdown } = await createApp(config);

  const server = app.listen(config.port, config.host, () => {
    const hw = hwaccel.getStatus();
    console.log(
      `[media-tools] Media Local Suite listening on http://${config.host}:${config.port}`
    );
    console.log(
      `[media-tools] Max upload: ${config.maxFileSizeMb} MB | Temp dir: ${config.tempDir} | Queues: video=${config.videoConcurrency}, media=${config.mediaConcurrency}`
    );
    console.log(`[media-tools] HW accel: ${hw.reason}`);
  });

  // Disable strict request timeout to support large streaming uploads (1 GB+).
  server.requestTimeout = 0;
  server.headersTimeout = 60 * 1000;
  server.keepAliveTimeout = 65 * 1000;

  let closing = false;
  const handleSignal = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[media-tools] Received ${signal}, shutting down cleanly...`);
    server.close(async () => {
      await shutdown();
      process.exit(0);
    });
    setTimeout(async () => {
      await shutdown();
      process.exit(0);
    }, 5000).unref();
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

main().catch((err) => {
  console.error('[media-tools] Fatal startup error:', err);
  process.exit(1);
});
