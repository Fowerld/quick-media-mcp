import { execSync } from "child_process";

// TODO: Add support for other OS
// - macOS: system_profiler SPDisplaysDataType + VideoToolbox (h264_videotoolbox)
// - Windows: dxdiag/WMI + D3D11VA/DXVA2 (h264_amf, h264_qsv, h264_nvenc)

// Standard resolutions with their typical bitrates
export const RESOLUTIONS = {
  "4k": { width: 3840, height: 2160, bitrate: "35M", label: "4K Ultra HD" },
  "1440p": { width: 2560, height: 1440, bitrate: "20M", label: "2K QHD" },
  "1080p": { width: 1920, height: 1080, bitrate: "12M", label: "Full HD" },
  "720p": { width: 1280, height: 720, bitrate: "6M", label: "HD" },
  "480p": { width: 854, height: 480, bitrate: "3M", label: "SD" },
  "360p": { width: 640, height: 360, bitrate: "1.5M", label: "Low" },
  "240p": { width: 426, height: 240, bitrate: "0.8M", label: "Potato" },
} as const;

export type ResolutionPreset = keyof typeof RESOLUTIONS;

export interface GpuInfo {
  vendor: "intel" | "nvidia" | "amd" | "unknown";
  model: string;
  encoder: string;
  supportsHardwareEncoding: boolean;
}

export interface SystemCapabilities {
  gpu: GpuInfo;
  recommendedResolution: ResolutionPreset;
  maxResolution: ResolutionPreset;
  framerate: 30 | 60;
}

// Detect GPU and encoder capabilities
export function detectGpu(): GpuInfo {
  try {
    // Try to detect GPU on Linux
    const lspci = execSync("lspci 2>/dev/null | grep -iE 'vga|3d|display'", {
      encoding: "utf-8",
    }).toLowerCase();

    // Check for NVIDIA
    if (lspci.includes("nvidia")) {
      const hasNvenc = checkEncoder("h264_nvenc");
      return {
        vendor: "nvidia",
        model: extractGpuModel(lspci, "nvidia"),
        encoder: hasNvenc ? "h264_nvenc" : "libx264",
        supportsHardwareEncoding: hasNvenc,
      };
    }

    // Check for Intel
    if (lspci.includes("intel")) {
      // Check for Intel Arc or Quick Sync
      const hasQsv = checkEncoder("h264_qsv");
      const hasVaapi = checkEncoder("h264_vaapi");
      const encoder = hasQsv ? "h264_qsv" : hasVaapi ? "h264_vaapi" : "libx264";

      return {
        vendor: "intel",
        model: extractGpuModel(lspci, "intel"),
        encoder,
        supportsHardwareEncoding: hasQsv || hasVaapi,
      };
    }

    // Check for AMD
    if (lspci.includes("amd") || lspci.includes("radeon")) {
      const hasVaapi = checkEncoder("h264_vaapi");
      return {
        vendor: "amd",
        model: extractGpuModel(lspci, "amd"),
        encoder: hasVaapi ? "h264_vaapi" : "libx264",
        supportsHardwareEncoding: hasVaapi,
      };
    }
  } catch {
    // Fallback for systems without lspci
  }

  return {
    vendor: "unknown",
    model: "Unknown GPU",
    encoder: "libx264",
    supportsHardwareEncoding: false,
  };
}

function checkEncoder(encoder: string): boolean {
  try {
    execSync(`ffmpeg -hide_banner -encoders 2>/dev/null | grep -q "${encoder}"`, {
      encoding: "utf-8",
    });
    return true;
  } catch {
    return false;
  }
}

function extractGpuModel(lspci: string, vendor: string): string {
  const lines = lspci.split("\n");
  for (const line of lines) {
    if (line.includes(vendor)) {
      // Extract the part after the colon
      const match = line.match(/:\s*(.+)/);
      if (match) {
        return match[1].trim().slice(0, 50);
      }
    }
  }
  return `${vendor} GPU`;
}

// Determine best settings based on GPU
export function detectCapabilities(): SystemCapabilities {
  const gpu = detectGpu();

  // Determine max resolution based on GPU
  let maxResolution: ResolutionPreset = "1080p";
  let recommendedResolution: ResolutionPreset = "1080p";
  let framerate: 30 | 60 = 60;

  if (gpu.supportsHardwareEncoding) {
    switch (gpu.vendor) {
      case "nvidia":
        // NVIDIA cards handle 4K60 easily
        maxResolution = "4k";
        recommendedResolution = "4k";
        framerate = 60;
        break;

      case "intel":
        // Intel Arc/Iris can do 4K, older UHD stick to 1080p
        if (gpu.model.toLowerCase().includes("arc") ||
            gpu.model.toLowerCase().includes("iris") ||
            gpu.model.toLowerCase().includes("ultra")) {
          maxResolution = "4k";
          recommendedResolution = "1080p"; // Safe default, 4K available
          framerate = 60;
        } else {
          maxResolution = "1080p";
          recommendedResolution = "1080p";
          framerate = 60;
        }
        break;

      case "amd":
        // AMD integrated can usually do 1080p60, dedicated can do 4K
        if (gpu.model.toLowerCase().includes("radeon rx")) {
          maxResolution = "4k";
          recommendedResolution = "1080p";
          framerate = 60;
        } else {
          maxResolution = "1080p";
          recommendedResolution = "1080p";
          framerate = 60;
        }
        break;
    }
  } else {
    // Software encoding - be conservative
    maxResolution = "1080p";
    recommendedResolution = "720p";
    framerate = 30;
  }

  return {
    gpu,
    recommendedResolution,
    maxResolution,
    framerate,
  };
}

// Calculate resolution maintaining aspect ratio
export function calculateResolution(
  targetPreset: ResolutionPreset,
  aspectRatio: number // width / height, e.g., 16/9 = 1.78
): { width: number; height: number; bitrate: string } {
  const preset = RESOLUTIONS[targetPreset];
  const standardRatio = 16 / 9;

  let width: number = preset.width;
  let height: number = preset.height;

  // Adjust for non-standard aspect ratios
  if (Math.abs(aspectRatio - standardRatio) > 0.1) {
    // Keep height, adjust width
    width = Math.round(height * aspectRatio);
    // Round to even number (required for most codecs)
    width = Math.round(width / 2) * 2;
  }

  return {
    width,
    height,
    bitrate: preset.bitrate,
  };
}

// Format capabilities for display
export function formatCapabilities(caps: SystemCapabilities): string {
  const lines = [
    `GPU: ${caps.gpu.model}`,
    `Encoder: ${caps.gpu.encoder}${caps.gpu.supportsHardwareEncoding ? " (hardware)" : " (software)"}`,
    `Recommended: ${caps.recommendedResolution} @ ${caps.framerate}fps`,
    `Max available: ${caps.maxResolution}`,
  ];
  return lines.join("\n");
}
