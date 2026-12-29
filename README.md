# Media Local Suite (`media-tools`)

A self-hosted, private, offline-first media conversion and processing suite for Linux homeservers (`amd64` and `arm64`), ready for Watchtower updates.

## Features (V1)

### Images (`sharp` + `libheif-examples`, ZIP export for batches)
- Batch convert between JPG, PNG, WebP, AVIF, and HEIC with quality control.
- Resize by width and/or height with aspect ratio lock and no-upscale option.
- Strip EXIF/XMP/IPTC metadata while preserving orientation.

### Audio (FFmpeg)
- Convert between MP3, WAV, FLAC, OGG, M4A, and OPUS with configurable bitrate.
- Extract the audio track from any video file.
- Trim a start to end segment with playback time helper buttons.

### Video (FFmpeg + ffprobe)
- Convert to MP4 (H.264/AAC) or WebM (VP9/Opus).
- Compress with presets (`Light`, `720p`, `1080p`) or exact target file size in MB (2-pass).
- Trim a segment in fast mode (`-c copy`, no re-encode) or precise frame-accurate mode.
- Convert to optimized GIF (2-pass `palettegen` + `paletteuse`) with adjustable FPS, width, and optional segment.

## Architecture & Security

- Node.js 20 + Express, locally compiled Tailwind CSS v3, locally vendored Lucide icons (zero CDN).
- Strict CSP (`script-src 'self'`), zero inline scripts, zero `innerHTML=`, zero `alert()`, zero `location.reload()`.
- Neutral / Carbon light and dark themes, responsive mobile-first UI, installable PWA with SHA-256 cache-busting.
- `Ctrl+K` / `Cmd+K` command palette, global Smart Drop routing, and server-side tool chaining (no re-upload).
- Streaming disk uploads up to 1 GB by default (`MAX_FILE_SIZE_MB=1024`) inside a dedicated `0700` directory backed by a Docker disk volume (never `tmpfs`).
- Real file validation via magic bytes, `sharp`, and `ffprobe`.
- Immediate cleanup on download completion, error, cancellation, TTL expiration, and server startup sweep.
- Asynchronous FIFO queues (`video` concurrency `1`, `media` concurrency `2`), clean cancellation (`AbortController` / `SIGTERM`), and real-time progress via SSE (`/api/jobs/:id/events`).
- Optional VAAPI hardware acceleration (`FFMPEG_HWACCEL=vaapi`) with automatic CPU fallback.

## Quick Start (Docker Compose)

```bash
docker compose up -d
```

Open `http://localhost:3020`.

Default image: `ghcr.io/local-suite/media-tools:latest` (multi-arch `linux/amd64` and `linux/arm64`, labeled for Watchtower).

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3020` | HTTP server port |
| `HOST` | `0.0.0.0` | Listen address |
| `MAX_FILE_SIZE_MB` | `1024` | Max upload size per file (MB) |
| `MAX_BATCH_FILES` | `50` | Max images per batch upload |
| `TEMP_DIR` | `/var/lib/media-tools/tmp` | Dedicated `0700` disk temp directory |
| `VIDEO_CONCURRENCY` | `1` | Parallel video jobs |
| `MEDIA_CONCURRENCY` | `2` | Parallel image/audio jobs |
| `JOB_TTL_MINUTES` | `30` | Cleanup TTL for abandoned temp jobs |
| `FFMPEG_HWACCEL` | `none` | Set to `vaapi` for hardware encoding with CPU fallback |
| `VAAPI_DEVICE` | `/dev/dri/renderD128` | VAAPI render device path |

## Optional VAAPI Setup

1. Set `FFMPEG_HWACCEL: "vaapi"` in `docker-compose.yml`.
2. Uncomment the `devices:` (`/dev/dri:/dev/dri`) and `group_add:` (`render`) lines.
3. Restart the container. Check `GET /api/health` to verify `capabilities.hwaccel.active`. If VAAPI fails at runtime, jobs automatically fall back to CPU encoding.

## Local Development

```bash
npm install
npm run build:assets
npm run check:standards
npm test
npm run dev
```

## Notes on Container Hardening

The `Dockerfile` uses a multi-stage `node:20-bookworm-slim` build, runs as `USER node`, exposes a `/api/health` `HEALTHCHECK`, and works with `read_only: true` and `cap_drop: [ALL]` when `TEMP_DIR` is mounted on a writable disk volume.
