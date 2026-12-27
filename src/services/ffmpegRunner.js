import { spawn } from 'node:child_process';

const MAX_STDERR_BYTES = 16 * 1024;

export function createAbortError(message = 'Job cancelled by user') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

export function runFfmpeg({
  ffmpegBin = 'ffmpeg',
  args = [],
  durationSec = 0,
  progressStart = 0,
  progressEnd = 99,
  signal,
  onProgress,
  cwd,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const fullArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
      '-nostats',
      ...args,
    ];

    const proc = spawn(ffmpegBin, fullArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd,
    });

    let stdoutBuffer = '';
    let stderrBuffer = '';
    let settled = false;
    let killTimer = null;

    const cleanupListeners = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      try {
        proc.kill('SIGTERM');
      } catch {
        // Process may already have exited.
      }
      killTimer = setTimeout(() => {
        if (!settled) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // Ignore.
          }
        }
      }, 3000);
      if (typeof killTimer.unref === 'function') {
        killTimer.unref();
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const reportOutTimeUs = (rawUs) => {
      if (!onProgress || !durationSec || durationSec <= 0) return;
      if (!rawUs || rawUs === 'N/A') return;
      const us = Number(rawUs);
      if (!Number.isFinite(us) || us < 0) return;
      const ratio = Math.min(1, Math.max(0, us / (durationSec * 1_000_000)));
      const mapped = Math.min(
        progressEnd,
        Math.round(progressStart + ratio * (progressEnd - progressStart))
      );
      onProgress(mapped);
    };

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) {
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        if (key === 'out_time_us' || key === 'out_time_ms') {
          reportOutTimeUs(val);
        } else if (key === 'progress' && val === 'end' && onProgress) {
          onProgress(progressEnd);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      if (stderrBuffer.length < MAX_STDERR_BYTES) {
        stderrBuffer += chunk.slice(0, MAX_STDERR_BYTES - stderrBuffer.length);
      }
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(new Error(`Failed to spawn ffmpeg: ${err.message}`));
    });

    proc.on('close', (code, exitSignal) => {
      if (settled) return;
      settled = true;
      cleanupListeners();

      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }

      if (code === 0) {
        if (onProgress) onProgress(progressEnd);
        resolve({ stderr: stderrBuffer.trim() });
        return;
      }

      const detail = stderrBuffer.trim() || `exit code ${code ?? 'unknown'} (${exitSignal || 'no signal'})`;
      const error = new Error(`FFmpeg processing failed: ${detail}`);
      error.exitCode = code;
      error.stderr = stderrBuffer.trim();
      reject(error);
    });
  });
}
