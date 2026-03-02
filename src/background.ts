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
let recordingStartTime = 0;

interface MCPVideoRequest {
  type: 'video:start' | 'video:stop' | 'video:status';
  id: string;
  format?: 'mp4' | 'webm' | 'gif';
  resolution?: string;
  framerate?: number;
  encoder?: string;
  bitrate?: string;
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
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });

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
    isRecording = false;
    const duration = Date.now() - recordingStartTime;

    // Path received directly from offscreen (already saved)
    if (pendingRequest) {
      sendMCPResponse(pendingRequest.id, true, message.path, undefined, undefined, duration);
      pendingRequest = null;
    }
    updateRecordingBadge();
    console.log(`[Video] Recording saved: ${message.path}`);
  } else if (message.type === 'recording-error') {
    console.error('[Video] Recording error received:', message.error);
    isRecording = false;
    if (pendingRequest) {
      sendMCPResponse(pendingRequest.id, false, undefined, undefined, message.error);
      pendingRequest = null;
    }
    updateRecordingBadge();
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

function updateContextMenu(): void {
  chrome.contextMenus.removeAll(() => {
    try {
      chrome.contextMenus.create({
        id: 'video-toggle-mcp-mode',
        title: mcpModeEnabled ? '✓ Disable MCP mode' : 'Enable MCP mode',
        contexts: ['action'],
      });
    } catch {
      // Menu already exists, ignore
    }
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

async function toggleRecording(): Promise<void> {
  if (isRecording) {
    await stopRecordingManual();
  } else {
    await startRecordingManual();
  }
}

async function startRecordingManual(): Promise<void> {
  console.log('[Video] startRecordingManual called');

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
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    console.log('[Video] Got stream ID:', streamId?.slice(0, 20) + '...');

    console.log('[Video] Sending start-recording message to offscreen...');
    chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'start-recording',
      streamId,
      format: 'webm',
      framerate: 60,
    });

    isRecording = true;
    recordingStartTime = Date.now();
    updateRecordingBadge();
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
    startRecordingManual().then(() => sendResponse({ ok: true }));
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
