// Quick Video - Browser tab recording for Claude
// Uses offscreen document for MediaRecorder (service workers can't access it directly)

const MCP_WS_URL = 'ws://localhost:9876';
const MCP_KEEPALIVE_ALARM = 'mcp-keepalive';
const MCP_INACTIVITY_ALARM = 'mcp-inactivity';
const MCP_INACTIVITY_TIMEOUT_MIN = 30; // Video sessions tend to be longer

let mcpSocket: WebSocket | null = null;
let mcpReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let mcpModeEnabled = false;
let isRecording = false;
let isConverting = false;
let conversionMessage = '';
let recordingStartTime = 0;
let recordingDuration = 0;
let convertingFormat = '';
let lastSavedFile = '';
let badgeLoaderInterval: ReturnType<typeof setInterval> | null = null;
let badgeFakeProgress = 0;

// Push state to popup
function broadcastState(): void {
  chrome.runtime.sendMessage({
    type: 'STATE_UPDATE',
    state: {
      enabled: mcpModeEnabled,
      connected: mcpSocket?.readyState === WebSocket.OPEN,
      recording: isRecording,
      recordingStartTime: isRecording ? recordingStartTime : 0,
      converting: isConverting,
      conversionMessage,
      convertingFormat,
      recordingDuration: isConverting ? recordingDuration : 0,
      conversionProgress: isConverting ? Math.round(badgeFakeProgress) : 0,
      lastSavedFile,
    },
  }).catch(() => {
    // Popup might be closed, ignore
  });
}

interface MCPVideoRequest {
  type: 'video:start' | 'video:stop' | 'video:status';
  id: string;
  format?: 'mp4' | 'webm-vp9' | 'webm-vp8' | 'webm' | 'gif';
  resolution?: string;
  framerate?: number;
  encoder?: string;
  bitrate?: string;
}

// ============================================
// Helpers
// ============================================

function getTabMediaStreamId(options: chrome.tabCapture.GetMediaStreamOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId(options, (streamId: string) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(streamId);
      }
    });
  });
}

// ============================================
// MCP WebSocket Connection
// ============================================

function connectToMCP(): void {
  if (!mcpModeEnabled) {
    return;
  }

  if (mcpSocket?.readyState === WebSocket.OPEN) {
    return;
  }

  try {
    mcpSocket = new WebSocket(MCP_WS_URL);

    mcpSocket.onopen = () => {
      console.log('[MCP] Connected to quick-media-mcp server');
      if (mcpReconnectTimer) {
        clearTimeout(mcpReconnectTimer);
        mcpReconnectTimer = null;
      }
      // Register with the unified MCP server
      mcpSocket?.send(JSON.stringify({
        type: 'register',
        name: 'mcp-chrome-video',
        capabilities: { screenshot: false, video: true },
      }));
      updateMCPBadge(true);
    };

    mcpSocket.onmessage = async (event) => {
      try {
        const request = JSON.parse(event.data) as MCPVideoRequest;
        resetInactivityTimer();

        if (request.type === 'video:start') {
          await handleVideoStart(request);
        } else if (request.type === 'video:stop') {
          await handleVideoStop(request);
        } else if (request.type === 'video:status') {
          handleVideoStatus(request);
        }
      } catch (e) {
        console.error('[MCP] Failed to handle message:', e);
      }
    };

    mcpSocket.onclose = () => {
      console.log('[MCP] Disconnected from MCP server');
      mcpSocket = null;
      if (mcpModeEnabled) {
        updateMCPBadge(false);
        scheduleMCPReconnect();
      }
    };

    mcpSocket.onerror = () => {
      mcpSocket?.close();
    };
  } catch (e) {
    console.error('[MCP] Connection failed:', e);
    scheduleMCPReconnect();
  }
}

function scheduleMCPReconnect(): void {
  if (!mcpModeEnabled || mcpReconnectTimer) {
    return;
  }
  mcpReconnectTimer = setTimeout(() => {
    mcpReconnectTimer = null;
    connectToMCP();
  }, 5000);
}

function disconnectFromMCP(): void {
  if (mcpReconnectTimer) {
    clearTimeout(mcpReconnectTimer);
    mcpReconnectTimer = null;
  }
  if (mcpSocket) {
    mcpSocket.close();
    mcpSocket = null;
  }
}

// ============================================
// Video Recording (via offscreen document)
// ============================================

let offscreenReady = false;
let pendingRequest: { id: string; format: string } | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  console.log('[Video] Checking for existing offscreen document...');

  try {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    console.log('[Video] Existing contexts:', existingContexts.length);

    if (existingContexts.length > 0) {
      offscreenReady = true;
      console.log('[Video] Offscreen already exists');
      return;
    }

    console.log('[Video] Creating offscreen document...');
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.USER_MEDIA],
      justification: 'Recording tab video',
    });
    // TODO: Remove this setTimeout - find a proper way to wait for offscreen ready
    await new Promise(resolve => setTimeout(resolve, 100));
    console.log('[Video] Offscreen document created!');
    offscreenReady = true;
  } catch (e) {
    console.error('[Video] Failed to create offscreen document:', e);
    throw e;
  }
}

async function handleVideoStart(request: MCPVideoRequest): Promise<void> {
  if (isRecording) {
    sendMCPResponse(request.id, false, undefined, undefined, 'Already recording');
    return;
  }

  try {
    // Get tab capture stream ID
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      sendMCPResponse(request.id, false, undefined, undefined, 'No active tab');
      return;
    }

    // Create offscreen document if needed
    await ensureOffscreenDocument();

    // Get stream ID for tab capture
    const streamId = await getTabMediaStreamId({ targetTabId: tab.id });

    // Send to offscreen document to start recording
    pendingRequest = { id: request.id, format: request.format || 'webm' };

    chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'start-recording',
      streamId,
      format: request.format || 'webm',
      framerate: request.framerate || 60,
    });

    isRecording = true;
    recordingStartTime = Date.now();
    updateRecordingBadge();

    sendMCPResponse(request.id, true);
  } catch (e) {
    const error = e instanceof Error ? e.message : 'Failed to start recording';
    sendMCPResponse(request.id, false, undefined, undefined, error);
  }
}

async function handleVideoStop(request: MCPVideoRequest): Promise<void> {
  if (!isRecording) {
    sendMCPResponse(request.id, false, undefined, undefined, 'Not recording');
    return;
  }

  pendingRequest = { id: request.id, format: 'webm' };

  chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'stop-recording',
  });
}

function handleVideoStatus(request: MCPVideoRequest): void {
  sendMCPResponse(request.id, true, undefined, isRecording);
}

// Handle messages from offscreen document
chrome.runtime.onMessage.addListener((message, _sender, _sendResponse) => {
  console.log('[Video] Received message:', message.type, message.target);

  if (message.target !== 'background') {
    return;
  }

  if (message.type === 'recording-complete') {
    console.log('[Video] Recording complete received, path:', message.path);
    stopBadgeLoader();

    // Animate to 99% before showing saved state
    badgeFakeProgress = 99;
    chrome.action.setBadgeText({ text: '99%' });
    broadcastState();

    const duration = Date.now() - recordingStartTime;
    const savedPath = message.path || '';

    setTimeout(() => {
      isRecording = false;
      isConverting = false;
      conversionMessage = '';
      lastSavedFile = savedPath;
      badgeFakeProgress = 0;

      if (pendingRequest) {
        sendMCPResponse(pendingRequest.id, true, savedPath, undefined, undefined, duration);
        pendingRequest = null;
      }
      updateRecordingBadge();
      broadcastState();
      // Clear saved file after 4s so popup stops showing it
      setTimeout(() => { lastSavedFile = ''; broadcastState(); }, 4000);
      console.log(`[Video] Recording saved: ${savedPath}`);
    }, 400);
  } else if (message.type === 'recording-error') {
    console.error('[Video] Recording error received:', message.error);
    isRecording = false;
    isConverting = false;
    conversionMessage = '';
    stopBadgeLoader();
    if (pendingRequest) {
      sendMCPResponse(pendingRequest.id, false, undefined, undefined, message.error);
      pendingRequest = null;
    }
    updateRecordingBadge();
    broadcastState();
  } else if (message.type === 'conversion-progress') {
    console.log('[Video] Conversion progress:', message.phase, message.progress);
    const wasConverting = isConverting;
    isRecording = false;
    isConverting = message.phase === 'converting' || message.phase === 'loading';
    conversionMessage = message.message || 'Converting...';
    if (!wasConverting && isConverting) {
      recordingDuration = Date.now() - recordingStartTime;
      startBadgeLoader(recordingDuration, convertingFormat);
    }
    // Don't broadcast here — the badge loader broadcasts on each tick
    // to avoid resetting the progress bar with a stale value
    if (!badgeLoaderInterval) {
      broadcastState();
    }
  } else if (message.type === 'conversion-error') {
    console.error('[Video] Conversion error:', message.error);
    isConverting = false;
    conversionMessage = '';
    stopBadgeLoader();
    updateRecordingBadge();
    broadcastState();
  }
});

async function saveRecording(blob: Blob, format: string): Promise<string | null> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `recording-${timestamp}.${format}`;

  // Convert blob to data URL
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });

  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false,
    conflictAction: 'uniquify',
  });

  return getDownloadPath(downloadId);
}

async function getDownloadPath(downloadId: number): Promise<string | null> {
  return new Promise((resolve) => {
    const listener = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id === downloadId && delta.state?.current === 'complete') {
        chrome.downloads.onChanged.removeListener(listener);
        chrome.downloads.search({ id: downloadId }, (downloads) => {
          resolve(downloads.length > 0 ? downloads[0].filename : null);
        });
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      resolve(null);
    }, 30000);
  });
}

// ============================================
// MCP Mode Management
// ============================================

async function enableMCPMode(): Promise<void> {
  mcpModeEnabled = true;
  await chrome.storage.local.set({ mcpModeEnabled: true });
  chrome.alarms.create(MCP_KEEPALIVE_ALARM, { periodInMinutes: 25 / 60 });
  resetInactivityTimer();
  connectToMCP();
  updateContextMenu();
  console.log('[MCP] Mode enabled');
}

async function disableMCPMode(): Promise<void> {
  mcpModeEnabled = false;
  await chrome.storage.local.set({ mcpModeEnabled: false });
  chrome.alarms.clear(MCP_KEEPALIVE_ALARM);
  chrome.alarms.clear(MCP_INACTIVITY_ALARM);
  disconnectFromMCP();
  updateMCPBadge(false);
  updateContextMenu();
  console.log('[MCP] Mode disabled');
}

function resetInactivityTimer(): void {
  chrome.alarms.clear(MCP_INACTIVITY_ALARM);
  chrome.alarms.create(MCP_INACTIVITY_ALARM, { delayInMinutes: MCP_INACTIVITY_TIMEOUT_MIN });
}

function updateMCPBadge(connected: boolean): void {
  if (!mcpModeEnabled) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }

  if (isRecording) {
    chrome.action.setBadgeText({ text: 'REC' });
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  } else {
    chrome.action.setBadgeText({ text: connected ? 'MCP' : '...' });
    chrome.action.setBadgeBackgroundColor({ color: connected ? '#22c55e' : '#f59e0b' });
  }
}

function updateRecordingBadge(): void {
  updateMCPBadge(mcpSocket?.readyState === WebSocket.OPEN);
}

// Keyframes: [timeFraction, progressValue]
// Designed so ~55% progress lands at ~50% of estimated conversion time
const LOADER_KEYFRAMES: [number, number][] = [
  [0, 3],
  [0.12, 10],   // slow ramp
  [0.17, 17],   // faster
  [0.22, 17],   // pause
  [0.30, 30],   // faster
  [0.35, 30],   // pause
  [0.42, 46],   // faster
  [0.46, 46],   // pause
  [0.52, 55],   // faster — ~50% time ≈ 55% progress
  [0.75, 73],   // slow steady
  [0.88, 91],   // fast
  [1.0, 91],    // hold until conversion finishes
];

function interpolateKeyframes(t: number): number {
  if (t <= 0) { return 3; }
  if (t >= 1) { return 91; }
  for (let i = 1; i < LOADER_KEYFRAMES.length; i++) {
    if (t <= LOADER_KEYFRAMES[i][0]) {
      const [t0, v0] = LOADER_KEYFRAMES[i - 1];
      const [t1, v1] = LOADER_KEYFRAMES[i];
      return v0 + (v1 - v0) * ((t - t0) / (t1 - t0));
    }
  }
  return 91;
}

function startBadgeLoader(durationMs: number, format: string): void {
  stopBadgeLoader();
  badgeFakeProgress = 3;

  chrome.action.setBadgeBackgroundColor({ color: '#3b82f6' });
  chrome.action.setBadgeText({ text: '3%' });
  broadcastState();

  // Estimate conversion time based on recording duration
  const baseOverheadMs = 2500;
  const multiplier = format === 'gif' ? 2.5 : 0.6;
  const estimatedMs = Math.max(baseOverheadMs + durationMs * multiplier, 3000);

  const tickMs = 200;
  let elapsed = 0;

  badgeLoaderInterval = setInterval(() => {
    elapsed += tickMs;
    const t = elapsed / estimatedMs;
    badgeFakeProgress = Math.max(badgeFakeProgress, interpolateKeyframes(t));
    const pct = Math.round(badgeFakeProgress);
    chrome.action.setBadgeText({ text: `${pct}%` });
    broadcastState();
  }, tickMs);
}

function stopBadgeLoader(): void {
  if (badgeLoaderInterval) {
    clearInterval(badgeLoaderInterval);
    badgeLoaderInterval = null;
  }
  badgeFakeProgress = 0;
}

function updateContextMenu(): void {
  chrome.contextMenus.removeAll().then(() => {
    chrome.contextMenus.create({
      id: 'video-toggle-mcp-mode',
      title: mcpModeEnabled ? '✓ Disable MCP mode' : 'Enable MCP mode',
      contexts: ['action'],
    });
    chrome.contextMenus.create({
      id: 'video-reload-extension',
      title: '🔄 Reload extension',
      contexts: ['action'],
    });
  });
}

function sendMCPResponse(
  id: string,
  success: boolean,
  path?: string,
  recording?: boolean,
  error?: string,
  duration?: number
): void {
  if (mcpSocket?.readyState === WebSocket.OPEN) {
    mcpSocket.send(JSON.stringify({ id, success, path, recording, error, duration }));
  }
}

// ============================================
// Keyboard Shortcut & Manual Toggle
// ============================================

// Bits per pixel per frame — consistent quality regardless of resolution/fps
const BITS_PER_PIXEL = 0.1;

const RESOLUTION_HEIGHTS: { [key: string]: number } = {
  '1080': 1080,
  '720': 720,
  '480': 480,
};

function computeBitrate(resolution: string, fps: number): number {
  const height = RESOLUTION_HEIGHTS[resolution] || 1080;
  const width = Math.round(height * (16 / 9));
  return Math.round(width * height * fps * BITS_PER_PIXEL);
}

async function toggleRecording(): Promise<void> {
  if (isRecording) {
    await stopRecordingManual();
  } else {
    const result = await chrome.storage.local.get(['recordingFormat', 'recordingResolution', 'recordingFps']);
    await startRecordingManual(result.recordingFormat || 'mp4', result.recordingResolution || 'native', parseInt(result.recordingFps, 10) || 60);
  }
}

async function startRecordingManual(format: string = 'mp4', resolution: string = 'native', fps: number = 60, mic: boolean = false): Promise<void> {
  console.log('[Video] startRecordingManual called, format:', format, 'resolution:', resolution, 'fps:', fps, 'mic:', mic);

  if (isRecording) {
    console.log('[Video] Already recording, skipping');
    return;
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    console.log('[Video] Active tab:', tab?.id, tab?.url);

    if (!tab?.id) {
      console.error('[Video] No active tab');
      return;
    }

    await ensureOffscreenDocument();

    console.log('[Video] Getting media stream ID...');
    const streamId = await getTabMediaStreamId({ targetTabId: tab.id });
    console.log('[Video] Got stream ID:', streamId?.slice(0, 20) + '...');

    const bitrate = computeBitrate(resolution, fps);
    console.log('[Video] Sending start-recording message to offscreen, format:', format, 'resolution:', resolution, 'bitrate:', bitrate, 'fps:', fps);
    chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'start-recording',
      format,
      resolution,
      bitrate,
      framerate: fps,
      mic,
    });

    isRecording = true;
    recordingStartTime = Date.now();
    convertingFormat = format;
    updateRecordingBadge();
    broadcastState();
    console.log('[Video] Recording started manually');
  } catch (e) {
    console.error('[Video] Failed to start recording:', e);
  }
}

async function stopRecordingManual(): Promise<void> {
  console.log('[Video] stopRecordingManual called, isRecording:', isRecording);

  if (!isRecording) {
    console.log('[Video] Not recording, skipping stop');
    return;
  }

  console.log('[Video] Sending stop-recording message to offscreen...');
  chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'stop-recording',
  });
  console.log('[Video] Stop message sent');
}

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-recording') {
    toggleRecording();
  }
});

// ============================================
// Event Listeners
// ============================================

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === MCP_KEEPALIVE_ALARM) {
    if (mcpModeEnabled && (!mcpSocket || mcpSocket.readyState !== WebSocket.OPEN)) {
      connectToMCP();
    }
  } else if (alarm.name === MCP_INACTIVITY_ALARM && !isRecording) {
    console.log('[MCP] Inactivity timeout - disabling MCP mode');
    disableMCPMode();
  }
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'video-toggle-mcp-mode') {
    if (mcpModeEnabled) {
      disableMCPMode();
    } else {
      enableMCPMode();
    }
  } else if (info.menuItemId === 'video-reload-extension') {
    chrome.runtime.reload();
  }
});

chrome.runtime.onStartup.addListener(() => {
  updateContextMenu();
});

chrome.runtime.onInstalled.addListener(() => {
  updateContextMenu();
});

// Handle popup messages
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'GET_MCP_STATE') {
    sendResponse({
      enabled: mcpModeEnabled,
      connected: mcpSocket?.readyState === WebSocket.OPEN,
      recording: isRecording,
      recordingStartTime: isRecording ? recordingStartTime : 0,
      converting: isConverting,
      conversionMessage,
      convertingFormat,
      recordingDuration: isConverting ? recordingDuration : 0,
      lastSavedFile,
    });
    return true;
  }
  if (message.type === 'SET_MCP_ENABLED') {
    if (message.enabled) {
      enableMCPMode();
    } else {
      disableMCPMode();
    }
    sendResponse({ ok: true });
    return true;
  }
  if (message.type === 'START_RECORDING') {
    startRecordingManual(message.format || 'mp4', message.resolution || 'native', message.fps || 60, message.mic || false).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === 'STOP_RECORDING') {
    stopRecordingManual().then(() => sendResponse({ ok: true }));
    return true;
  }
});

// Restore state on startup
chrome.storage.local.get(['mcpModeEnabled'], (result) => {
  if (result.mcpModeEnabled) {
    enableMCPMode();
  } else {
    updateContextMenu();
  }
});
