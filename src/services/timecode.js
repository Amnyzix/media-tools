export class TimecodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimecodeError';
    this.statusCode = 400;
  }
}

export function parseTimecode(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  const str = String(raw).trim();
  if (!str) return null;

  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const val = Number(str);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = str.split(':');
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((p) => Number(p));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
      return null;
    }
    if (parts.length === 2) {
      return nums[0] * 60 + nums[1];
    }
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
  }

  return null;
}

export function validateSegment(rawStart, rawEnd, durationSec, { required = true } = {}) {
  const start = parseTimecode(rawStart);
  const end = parseTimecode(rawEnd);

  if (!required && start === null && end === null) {
    return null;
  }

  const effectiveStart = start === null ? 0 : start;
  const effectiveEnd = end === null ? durationSec : end;

  if (rawStart !== undefined && rawStart !== '' && start === null) {
    throw new TimecodeError('Invalid start time format (use seconds, MM:SS, or HH:MM:SS)');
  }
  if (rawEnd !== undefined && rawEnd !== '' && end === null) {
    throw new TimecodeError('Invalid end time format (use seconds, MM:SS, or HH:MM:SS)');
  }
  if (effectiveStart < 0) {
    throw new TimecodeError('Start time cannot be negative');
  }
  if (effectiveEnd <= effectiveStart) {
    throw new TimecodeError('End time must be greater than start time');
  }
  if (durationSec > 0 && effectiveEnd > durationSec + 0.5) {
    throw new TimecodeError(
      `End time (${effectiveEnd.toFixed(2)}s) exceeds media duration (${durationSec.toFixed(2)}s)`
    );
  }

  const clampedEnd = durationSec > 0 ? Math.min(effectiveEnd, durationSec) : effectiveEnd;
  return {
    start: Number(effectiveStart.toFixed(3)),
    end: Number(clampedEnd.toFixed(3)),
    segmentDuration: Number((clampedEnd - effectiveStart).toFixed(3)),
  };
}
