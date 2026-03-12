# Quick Media MCP

Unified MCP server for Quick Screenshot & Quick Video Chrome extensions.
Enables Claude Code to capture screenshots and record videos, including **true 4K recording** on any screen.

## Features

- **Screenshot capture** via Quick Screenshot extension
- **Video recording** via Quick Video extension
- **4K recording** on any screen (via Docker container with virtual display)
- **Hardware encoding** support (NVENC, VAAPI)
- **WebRTC preview** for low-latency interaction

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Docker Container (Xvfb 4K)                             │
│  ┌─────────────────────────────────────────────────┐    │
│  │  Chrome (3840x2160)                             │    │
│  │  Real 4K rendering                              │    │
│  └─────────────────────────────────────────────────┘    │
│       │                              │                  │
│       │ ffmpeg                       │ WebRTC/VNC       │
│       ▼                              ▼                  │
│  ┌──────────┐                  ┌──────────┐            │
│  │ Recording │                  │ Preview  │            │
│  │ 4K 60fps  │                  │ 720p     │            │
│  └──────────┘                  └──────────┘            │
└─────────────────────────────────────────────────────────┘
        │                              │
        │                              │ port 6080
        ▼                              ▼
   /recordings/                  Your browser
                                 (interaction)
```

## Minimum Requirements

### For 4K 60fps Recording

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| CPU | 4 cores | 8+ cores |
| RAM | 8 GB | 16 GB |
| Storage | SSD (300 MB/min) | NVMe SSD |
| GPU (optional) | - | NVIDIA GTX 1060+ / Intel QuickSync |

### For 1080p 60fps Recording

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| CPU | 2 cores | 4+ cores |
| RAM | 4 GB | 8 GB |
| Storage | SSD (100 MB/min) | SSD |

### Encoding Performance

| Encoder | 4K60 CPU Usage | Quality |
|---------|----------------|---------|
| libx264 (software) | 80-100% | Excellent |
| h264_nvenc (NVIDIA) | 5-10% | Excellent |
| h264_vaapi (Intel/AMD) | 10-20% | Very Good |

## Quick Start

### 1. Install MCP Server

```bash
npm install -g quick-media-mcp
quick-media-mcp --install
```

### 2. Start Recording Container (for 4K)

```bash
cd docker
docker-compose up -d recorder
```

### 3. Access Preview

Open http://localhost:6080 in your browser to see and interact with the 4K Chrome instance.

### 4. Install Extensions

- Quick Screenshot: [Chrome Web Store link]
- Quick Video: [Chrome Web Store link]

Enable "MCP Mode" in each extension.

### 5. Use via Claude Code

```
# Screenshot
mcp__quick-media__screenshot_capture

# Start 4K recording
mcp__quick-media__video_start --quality 4k --framerate 60

# Stop recording
mcp__quick-media__video_stop
```

## MCP Tools

### Screenshot

| Tool | Description |
|------|-------------|
| `screenshot_capture` | Capture screenshot (png/jpeg/webp/gif) |
| `screenshot_status` | Check extension connection |

### Video

| Tool | Description |
|------|-------------|
| `video_start` | Start recording (mp4/webm/gif, 720p-4K, 30-60fps) |
| `video_stop` | Stop and save recording |
| `video_status` | Check connection and recording state |

## Configuration

### Recording Quality Presets

| Preset | Resolution | Bitrate | File Size (~1min) |
|--------|------------|---------|-------------------|
| 720p | 1280x720 | 10 Mbps | ~75 MB |
| 1080p | 1920x1080 | 20 Mbps | ~150 MB |
| 4k | 3840x2160 | 40 Mbps | ~300 MB |

### Environment Variables

```bash
RESOLUTION=3840x2160x24  # Virtual display resolution
FRAMERATE=60             # Recording framerate
BITRATE=40M              # Encoding bitrate
CODEC=libx264            # Video codec
```

## GPU Acceleration

### NVIDIA (NVENC)

```yaml
# docker-compose.yml
deploy:
  resources:
    reservations:
      devices:
        - driver: nvidia
          count: 1
          capabilities: [gpu]
```

### Intel/AMD (VAAPI)

```yaml
devices:
  - /dev/dri:/dev/dri
```

## License

MIT
