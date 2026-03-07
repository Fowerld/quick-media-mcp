interface MCPState {
  enabled: boolean;
  connected: boolean;
  recording?: boolean;
  recordingStartTime?: number;
  converting?: boolean;
  conversionMessage?: string;
  convertingFormat?: string;
  recordingDuration?: number;
  conversionProgress?: number;
  lastSavedFile?: string;
}

const mcpToggle = document.getElementById('mcp-toggle') as HTMLInputElement;
const copyBtn = document.getElementById('copy-btn') as HTMLButtonElement;
const btnToggle = document.getElementById('btn-toggle') as HTMLButtonElement;
const btnMic = document.getElementById('btn-mic') as HTMLButtonElement;
const formatSelect = document.getElementById('format-select') as HTMLSelectElement;
const resolutionSelect = document.getElementById('resolution-select') as HTMLSelectElement;
const fpsSelect = document.getElementById('fps-select') as HTMLSelectElement;
const statusConnected = document.getElementById('status-connected')!;
const statusRecording = document.getElementById('status-recording')!;
const statusSaved = document.getElementById('status-saved')!;
const statusConverting = document.getElementById('status-converting')!;
const statusDisconnected = document.getElementById('status-disconnected')!;
const statusDisabled = document.getElementById('status-disabled')!;
const installSection = document.getElementById('install-section')!;
const convertingMessage = document.getElementById('converting-message')!;
const progressFill = document.getElementById('progress-fill')!;
const recordingTimer = document.getElementById('recording-timer')!;
const savedMessage = document.getElementById('saved-message')!;

let timerInterval: ReturnType<typeof setInterval> | null = null;
let isCurrentlyRecording = false;
let micEnabled = true;

const INSTALL_COMMAND = 'npm i -g quick-media-mcp && quick-media-mcp --install';

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function startTimer(startTime: number): void {
  stopTimer();
  recordingTimer.textContent = formatElapsed(Date.now() - startTime);
  timerInterval = setInterval(() => {
    recordingTimer.textContent = formatElapsed(Date.now() - startTime);
  }, 1000);
}

function stopTimer(): void {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}


function updateUI(state: MCPState): void {
  mcpToggle.checked = state.enabled;

  // Update toggle button
  isCurrentlyRecording = state.recording || false;
  btnToggle.innerHTML = '<span class="icon"></span>';
  if (state.recording) {
    btnToggle.className = 'btn-record recording';
  } else {
    btnToggle.className = 'btn-record idle';
  }
  btnToggle.disabled = state.converting || false;

  // Disable settings while recording/converting
  const busy = state.recording || state.converting || false;

  // Mic toggle: disabled for GIF and while busy
  const isGif = formatSelect.value === 'gif';
  if (isGif && micEnabled) {
    micEnabled = false;
    btnMic.classList.remove('active');
  }
  btnMic.disabled = isGif || busy;
  formatSelect.disabled = busy;
  resolutionSelect.disabled = busy;
  fpsSelect.disabled = busy;

  // Hide all status
  statusConnected.classList.add('hidden');
  statusRecording.classList.add('hidden');
  statusSaved.classList.add('hidden');
  statusConverting.classList.add('hidden');
  statusDisconnected.classList.add('hidden');
  statusDisabled.classList.add('hidden');
  installSection.classList.add('hidden');

  // Recording/converting states always take priority over MCP states
  if (state.converting) {
    stopTimer();
    statusConverting.classList.remove('hidden');
    if (state.conversionMessage) {
      convertingMessage.textContent = state.conversionMessage;
    }
    progressFill.style.width = `${state.conversionProgress || 0}%`;
  } else if (state.recording) {
    statusRecording.classList.remove('hidden');
    if (state.recordingStartTime) {
      startTimer(state.recordingStartTime);
    }
  } else {
    stopTimer();

    if (state.lastSavedFile) {
      statusSaved.classList.remove('hidden');
      savedMessage.textContent = `Saved ${state.lastSavedFile}`;
    } else if (!state.enabled) {
      statusDisabled.classList.remove('hidden');
    } else if (state.connected) {
      statusConnected.classList.remove('hidden');
    } else {
      statusDisconnected.classList.remove('hidden');
      installSection.classList.remove('hidden');
    }
  }
}

async function getMCPState(): Promise<MCPState> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'GET_MCP_STATE' }, (response: MCPState) => {
      resolve(response || { enabled: false, connected: false, recording: false });
    });
  });
}

async function setMCPEnabled(enabled: boolean): Promise<void> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'SET_MCP_ENABLED', enabled }, () => {
      resolve();
    });
  });
}

// Initialize
getMCPState().then(updateUI);

// Restore saved settings
chrome.storage.local.get(['recordingFormat', 'recordingResolution', 'recordingFps'], (result) => {
  if (result.recordingFormat) {
    formatSelect.value = result.recordingFormat;
  }
  if (result.recordingResolution) {
    resolutionSelect.value = result.recordingResolution;
  }
  if (result.recordingFps) {
    fpsSelect.value = result.recordingFps;
  }
});

// Toggle MCP mode
mcpToggle.addEventListener('change', async () => {
  await setMCPEnabled(mcpToggle.checked);
  setTimeout(async () => {
    const state = await getMCPState();
    updateUI(state);
  }, 500);
});

// Copy command
copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(INSTALL_COMMAND);
    copyBtn.textContent = 'Copied!';
    copyBtn.classList.add('copied');
    setTimeout(() => {
      copyBtn.textContent = 'Copy';
      copyBtn.classList.remove('copied');
    }, 2000);
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = INSTALL_COMMAND;
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
    copyBtn.textContent = 'Copied!';
    copyBtn.classList.add('copied');
    setTimeout(() => {
      copyBtn.textContent = 'Copy';
      copyBtn.classList.remove('copied');
    }, 2000);
  }
});

// Mic toggle
btnMic.addEventListener('click', () => {
  micEnabled = !micEnabled;
  btnMic.classList.toggle('active', micEnabled);
});

// Disable mic when switching to GIF
formatSelect.addEventListener('change', () => {
  const isGif = formatSelect.value === 'gif';
  if (isGif && micEnabled) {
    micEnabled = false;
    btnMic.classList.remove('active');
  }
  btnMic.disabled = isGif;
});

// Toggle recording
btnToggle.addEventListener('click', () => {
  btnToggle.disabled = true;
  if (isCurrentlyRecording) {
    chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }, () => {
      setTimeout(() => getMCPState().then(updateUI), 500);
    });
  } else {
    const format = formatSelect.value;
    const resolution = resolutionSelect.value;
    const fps = parseInt(fpsSelect.value, 10);
    chrome.storage.local.set({ recordingFormat: format, recordingResolution: resolution, recordingFps: fpsSelect.value });
    chrome.runtime.sendMessage({ type: 'START_RECORDING', format, resolution, fps, mic: micEnabled }, () => {
      setTimeout(() => getMCPState().then(updateUI), 500);
    });
  }
});

// Listen for state changes (pushed from background)
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'STATE_UPDATE') {
    updateUI(message.state);
  }
});
