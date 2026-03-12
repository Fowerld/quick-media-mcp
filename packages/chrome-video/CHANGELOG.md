# Changelog

## 0.1.0 — 2026-03-09

First minor release.

### Features

- **Screen recording** with cursor visibility via `getDisplayMedia`
- **Format support**: MP4 (H.264), WebM VP9, WebM VP8, GIF
- **FFmpeg WASM** bundled locally for in-browser conversion (MP4 & GIF)
- **Configurable settings**: format, resolution (native/1080p/720p/480p), FPS (60/30/24/15)
- **Microphone capture** with toggle — mixes mic audio with tab audio via AudioContext
- **MCP integration** for Claude Code (start/stop recording via MCP commands)
- **Popup UI**: unified play/stop button, mic toggle, animated progress loader during conversion
- **Keyboard shortcut**: `Alt+Shift+V` to toggle recording
- **Extension badge**: live conversion progress percentage

### Technical

- Two-pass GIF conversion with palette generation for quality
- Chrome WebM 1000fps timebase fix (`-r` flag to skip duplicate frames)
- Fake progress loader with keyframe-based curve synced between popup and badge
- Offscreen document architecture (service worker + offscreen for MediaRecorder)
