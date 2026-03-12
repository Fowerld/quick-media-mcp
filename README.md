# quick-media-mcp

MCP server and Chrome extensions for screen recording and screenshots, designed for [Claude Code](https://claude.com/claude-code).

## Architecture

```
Claude Code
    ↓ MCP protocol (stdio)
quick-media-mcp server
    ↓ WebSocket (localhost:9876)
Chrome Extensions (Quick Video / Quick Screenshot)
    ↓ getDisplayMedia / captureVisibleTab
Browser
```

## Packages

| Package | Description | Published |
|---------|-------------|-----------|
| [`packages/server`](packages/server/) | MCP server — bridge between Claude Code and extensions | npm |
| [`packages/chrome-video`](packages/chrome-video/) | Chrome extension — screen/tab recording (WebM, MP4, GIF) | - |
| [`packages/chrome-screenshot`](packages/chrome-screenshot/) | Chrome extension — screenshots (PNG, JPEG, WebP, GIF) | - |

## Quick start

### 1. Install

```bash
git clone git@github.com:Fowerld/quick-media-mcp.git
cd quick-media-mcp
npm install
npm run build
```

### 2. Load extensions in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select `packages/chrome-video/dist/`
4. **Load unpacked** → select `packages/chrome-screenshot/dist/`

### 3. Configure Claude Code

Add to your MCP config (`~/.claude/settings.json`):

```json
{
  "mcpServers": {
    "quick-media": {
      "command": "node",
      "args": ["<path-to-repo>/packages/server/dist/cli.js"]
    }
  }
}
```

Or install globally:

```bash
cd packages/server
npm install -g .
quick-media-mcp --install
```

### 4. Connect

Enable the **MCP** toggle in each extension's popup. The badge turns blue when connected.

## MCP tools

| Tool | Description |
|------|-------------|
| `video_start` | Start screen recording (format, resolution, fps, audio) |
| `video_stop` | Stop recording, returns file path |
| `video_status` | Check extension connection and recording state |
| `screenshot_capture` | Take a screenshot (format, quality, area selection) |
| `screenshot_status` | Check extension connection |
| `system_info` | Display detected GPU/encoder capabilities |

## Platform notes

- **Linux**: Chrome's `getDisplayMedia` does not expose system audio. The MCP server bridges this gap via PipeWire (`pw-record`) when available.
- **First recording**: Chrome requires a user gesture to authorize screen capture. You must click to select the capture source on the first recording of a session.

## Development

```bash
npm run build:server       # build MCP server only
npm run build:video        # build video extension only
npm run build:screenshot   # build screenshot extension only
npm run build              # build everything
```

## License

MIT
