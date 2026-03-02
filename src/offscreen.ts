// Offscreen document for video recording
// Service workers can't use MediaRecorder, so we do it here

let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let currentFormat = 'webm';

console.log('[Offscreen] Document loaded');

chrome.runtime.onMessage.addListener((message) => {
  console.log('[Offscreen] Received message:', message);

  if (message.target !== 'offscreen') {
    return;
  }

  if (message.type === 'start-recording') {
    console.log('[Offscreen] Starting recording...');
    startRecording(message.streamId, message.format, message.framerate);
  } else if (message.type === 'stop-recording') {
    console.log('[Offscreen] Stopping recording...');
    stopRecording();
  }
});

async function startRecording(streamId: string, format: string, framerate: number): Promise<void> {
  try {
    currentFormat = format;
    recordedChunks = [];

    // Get the stream from the tab
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
          maxFrameRate: framerate,
        },
      },
    } as MediaStreamConstraints);

    // Determine mime type
    const mimeType = getMimeType(format);

    // Create MediaRecorder
    mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 12000000, // 12 Mbps for good quality
    });

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        recordedChunks.push(event.data);
      }
    };

    mediaRecorder.onstop = async () => {
      console.log('[Offscreen] MediaRecorder stopped, chunks:', recordedChunks.length);
      const blob = new Blob(recordedChunks, { type: mimeType });
      console.log('[Offscreen] Blob created, size:', blob.size);

      // Stop all tracks
      stream.getTracks().forEach((track) => track.stop());

      // Save directly from offscreen using blob URL (no base64 conversion!)
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `recording-${timestamp}.${format === 'mp4' ? 'mp4' : 'webm'}`;
      const blobUrl = URL.createObjectURL(blob);
      console.log('[Offscreen] BlobURL created:', blobUrl);

      try {
        // chrome.downloads not available in offscreen, use <a> element
        console.log('[Offscreen] Triggering download via <a> element...');
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        console.log('[Offscreen] Download triggered:', filename);

        // Cleanup after a delay
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

        chrome.runtime.sendMessage({
          target: 'background',
          type: 'recording-complete',
          path: filename,
          format: format === 'mp4' ? 'mp4' : 'webm',
        });
      } catch (e) {
        console.error('[Offscreen] Download error:', e);
        URL.revokeObjectURL(blobUrl);
        chrome.runtime.sendMessage({
          target: 'background',
          type: 'recording-error',
          error: e instanceof Error ? e.message : 'Download failed',
        });
      }
    };

    mediaRecorder.onerror = (event) => {
      console.error('MediaRecorder error:', event);
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'recording-error',
        error: 'MediaRecorder error',
      });
    };

    // Start recording
    mediaRecorder.start(1000); // Collect data every second
    console.log('[Offscreen] Recording started');
  } catch (e) {
    console.error('[Offscreen] Failed to start recording:', e);
    chrome.runtime.sendMessage({
      target: 'background',
      type: 'recording-error',
      error: e instanceof Error ? e.message : 'Failed to start recording',
    });
  }
}

function stopRecording(): void {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
    console.log('[Offscreen] Recording stopped');
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function getDownloadPath(downloadId: number): Promise<string | null> {
  return new Promise((resolve) => {
    const listener = (delta: chrome.downloads.DownloadDelta) => {
      if (delta.id === downloadId && delta.state?.current === 'complete') {
        chrome.downloads.onChanged.removeListener(listener);
        chrome.downloads.search({ id: downloadId }, (downloads) => {
          resolve(downloads.length > 0 ? downloads[0].filename || null : null);
        });
      }
    };
    chrome.downloads.onChanged.addListener(listener);
    setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      resolve(null);
    }, 60000); // 60s timeout for large files
  });
}

function getMimeType(format: string): string {
  // Check browser support
  const types = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
    'video/mp4',
  ];

  for (const type of types) {
    if (MediaRecorder.isTypeSupported(type)) {
      console.log(`[Offscreen] Using mime type: ${type}`);
      return type;
    }
  }

  return 'video/webm';
}
