import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { WebSocketServer, WebSocket } from "ws";
import { detectCapabilities, formatCapabilities, RESOLUTIONS, type ResolutionPreset } from "./capabilities.js";

const WS_PORT = 9876;

// Detect system capabilities at startup
const systemCaps = detectCapabilities();

// Extension capabilities - what each extension supports
interface ExtensionCapabilities {
  screenshot: boolean;
  video: boolean;
}

interface ExtensionClient {
  ws: WebSocket;
  capabilities: ExtensionCapabilities;
  name: string;
}

// Recording config
const RECORDING_PRESETS = {
  "720p": { width: 1280, height: 720 },
  "1080p": { width: 1920, height: 1080 },
  "4k": { width: 3840, height: 2160 },
} as const;

type RecordingQuality = keyof typeof RECORDING_PRESETS | "auto";
type VideoFormat = "mp4" | "webm" | "gif";
type ImageFormat = "png" | "jpeg" | "webp" | "gif";

interface ScreenshotRequest {
  id: string;
  type: "screenshot";
  format: ImageFormat;
  quality?: number;
  resolution?: RecordingQuality;
}

interface VideoStartRequest {
  id: string;
  type: "video:start";
  format?: VideoFormat;
  quality?: RecordingQuality;
  framerate?: number;
}

interface VideoControlRequest {
  id: string;
  type: "video:stop" | "video:status";
}

type VideoRequest = VideoStartRequest | VideoControlRequest;
type MediaRequest = ScreenshotRequest | VideoRequest;

interface MediaResponse {
  id: string;
  success: boolean;
  path?: string;
  duration?: number;
  recording?: boolean;
  error?: string;
}

class ExtensionBridge {
  private wss: WebSocketServer;
  private clients = new Map<string, ExtensionClient>();
  private pendingRequests = new Map<
    string,
    {
      resolve: (response: MediaResponse) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(port: number) {
    this.wss = new WebSocketServer({ port });

    this.wss.on("connection", (ws) => {
      const clientId = crypto.randomUUID();

      ws.on("message", (data) => {
        try {
          const message = JSON.parse(data.toString());

          // Handle registration
          if (message.type === "register") {
            this.clients.set(clientId, {
              ws,
              capabilities: message.capabilities || { screenshot: false, video: false },
              name: message.name || "unknown",
            });
            console.error(`[MCP] Extension connected: ${message.name} (${Object.entries(message.capabilities).filter(([,v]) => v).map(([k]) => k).join(", ")})`);
            return;
          }

          // Handle response
          const pending = this.pendingRequests.get(message.id);
          if (pending) {
            clearTimeout(pending.timeout);
            pending.resolve(message);
            this.pendingRequests.delete(message.id);
          }
        } catch (e) {
          console.error("[MCP] Failed to parse message:", e);
        }
      });

      ws.on("close", () => {
        const client = this.clients.get(clientId);
        if (client) {
          console.error(`[MCP] Extension disconnected: ${client.name}`);
          this.clients.delete(clientId);
        }
      });
    });

    console.error(`[MCP] WebSocket server listening on port ${port}`);
  }

  private getClientWithCapability(capability: keyof ExtensionCapabilities): ExtensionClient | null {
    for (const client of this.clients.values()) {
      if (client.capabilities[capability] && client.ws.readyState === WebSocket.OPEN) {
        return client;
      }
    }
    return null;
  }

  hasScreenshot(): boolean {
    return this.getClientWithCapability("screenshot") !== null;
  }

  hasVideo(): boolean {
    return this.getClientWithCapability("video") !== null;
  }

  async sendRequest(
    capability: keyof ExtensionCapabilities,
    request: { [key: string]: unknown },
    timeoutMs = 60000
  ): Promise<MediaResponse> {
    const client = this.getClientWithCapability(capability);

    if (!client) {
      const extName = capability === "screenshot" ? "Quick Screenshot" : "Quick Video";
      return {
        id: "",
        success: false,
        error: `${extName} extension not connected. Install and enable MCP mode.`,
      };
    }

    const id = crypto.randomUUID();
    const fullRequest = { id, ...request };

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        resolve({
          id,
          success: false,
          error: "Request timeout - no response from extension",
        });
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, timeout });
      client.ws.send(JSON.stringify(fullRequest));
    });
  }
}

export async function startServer(version: string): Promise<void> {
  const bridge = new ExtensionBridge(WS_PORT);

  // Log detected capabilities
  console.error("[MCP] System capabilities detected:");
  console.error(formatCapabilities(systemCaps).split("\n").map(l => `[MCP]   ${l}`).join("\n"));

  const server = new McpServer({
    name: "quick-media",
    version,
  });

  // ==================== SYSTEM INFO ====================

  server.tool(
    "system_info",
    "Show detected system capabilities for recording",
    {},
    async () => ({
      content: [{
        type: "text" as const,
        text: formatCapabilities(systemCaps),
      }],
    })
  );

  // ==================== SCREENSHOT TOOLS ====================

  // @ts-expect-error MCP SDK type recursion issue with TS 5.9 + Zod schemas
  server.registerTool(
    "screenshot_capture",
    {
      description: "Capture a screenshot of the current browser tab",
      inputSchema: {
        format: z
          .enum(["png", "jpeg", "webp", "gif"])
          .optional()
          .describe("Output format (default: png)"),
        quality: z
          .number()
          .min(1)
          .max(100)
          .optional()
          .describe("Quality for JPEG/WebP, 1-100 (default: 92)"),
        resolution: z
          .enum(["auto", "720p", "1080p", "4k"])
          .optional()
          .describe("Capture resolution (default: auto = native viewport)"),
      },
    },
    async (params) => {
      const format = params.format ?? "png";
      const quality = params.quality ?? 92;
      const resolution = params.resolution ?? "auto";
      const response = await bridge.sendRequest("screenshot", {
        type: "screenshot",
        format,
        quality,
        resolution,
      });

      if (response.success) {
        return {
          content: [{ type: "text" as const, text: `Screenshot saved to: ${response.path}` }],
        };
      }
      return {
        content: [{ type: "text" as const, text: `Screenshot failed: ${response.error}` }],
        isError: true,
      };
    }
  );

  server.tool(
    "screenshot_status",
    "Check if Quick Screenshot extension is connected",
    {},
    async () => ({
      content: [{
        type: "text" as const,
        text: bridge.hasScreenshot()
          ? "Quick Screenshot extension is connected and ready."
          : "Quick Screenshot extension is not connected.",
      }],
    })
  );

  // ==================== VIDEO TOOLS ====================

  // @ts-expect-error MCP SDK type recursion issue with TS 5.9 + Zod schemas
  server.registerTool(
    "video_start",
    {
      description: "Start recording the current browser tab. Uses auto-detection for optimal settings.",
      inputSchema: {
        resolution: z
          .enum(["auto", "4k", "1440p", "1080p", "720p", "480p", "360p", "240p"])
          .optional()
          .describe("Recording resolution (default: auto = best for your system)"),
        format: z
          .enum(["mp4", "webm", "gif"])
          .optional()
          .describe("Output format (default: mp4)"),
      },
    },
    async (params) => {
      const resolution = params.resolution ?? "auto";
      const format = params.format ?? "mp4";
      // Resolve "auto" to recommended resolution
      const actualResolution: ResolutionPreset = resolution === "auto"
        ? systemCaps.recommendedResolution
        : resolution as ResolutionPreset;

      const preset = RESOLUTIONS[actualResolution];
      const framerate = systemCaps.framerate;

      const response = await bridge.sendRequest("video", {
        type: "video:start",
        format,
        resolution: actualResolution,
        framerate,
        encoder: systemCaps.gpu.encoder,
        bitrate: preset.bitrate,
      });

      if (response.success) {
        const info = [
          `Recording started:`,
          `  Resolution: ${preset.width}x${preset.height} (${preset.label})`,
          `  Framerate: ${framerate}fps`,
          `  Encoder: ${systemCaps.gpu.encoder}`,
          `  Bitrate: ${preset.bitrate}`,
        ].join("\n");
        return {
          content: [{ type: "text" as const, text: info }],
        };
      }
      return {
        content: [{ type: "text" as const, text: `Failed to start recording: ${response.error}` }],
        isError: true,
      };
    }
  );

  server.tool(
    "video_stop",
    "Stop recording and save the video",
    {},
    async () => {
      const response = await bridge.sendRequest("video", { type: "video:stop" });

      if (response.success) {
        const duration = response.duration ? ` (${(response.duration / 1000).toFixed(1)}s)` : "";
        return {
          content: [{ type: "text" as const, text: `Recording saved to: ${response.path}${duration}` }],
        };
      }
      return {
        content: [{ type: "text" as const, text: `Failed to stop recording: ${response.error}` }],
        isError: true,
      };
    }
  );

  server.tool(
    "video_status",
    "Check Quick Video connection and recording state",
    {},
    async () => {
      if (!bridge.hasVideo()) {
        return {
          content: [{
            type: "text" as const,
            text: "Quick Video extension is not connected.",
          }],
        };
      }

      const response = await bridge.sendRequest("video", { type: "video:status" });
      const status = response.recording ? "Recording in progress" : "Ready";

      return {
        content: [{
          type: "text" as const,
          text: `Quick Video extension connected. Status: ${status}`,
        }],
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[MCP] Server started");
}
