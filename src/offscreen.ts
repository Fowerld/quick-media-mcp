// Offscreen document for video recording
// Service workers can't use MediaRecorder, so we do it here

import { convertWebMToMP4, convertWebMToGIF, preloadFFmpeg } from './converter';

let mediaRecorder: MediaRecorder | null = null;
let recordedChunks: Blob[] = [];
let requestedFormat = 'webm';
let recordingFps = 60;

console.log('[Offscreen] Document loaded');

// Preload FFmpeg in background for faster first conversion
preloadFFmpeg();

chrome.runtime.onMessage.addListener((message) => {
  console.log('[Offscreen] Received message:', message.type);

  if (message.target !== 'offscreen') {
    return;
  }

  if (message.type === 'start-recording') {
    startRecording(message.format || 'webm', message.framerate || 60, message.bitrate || 6000000, message.resolution || 'native', message.mic || false);
  } else if (message.type === 'stop-recording') {
    stopRecording();
  }
});

let micStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;

async function startRecording(format: string, framerate: number, bitrate: number, resolution: string = 'native', mic: boolean = false): Promise<void> {
  try {
    requestedFormat = format;
    recordingFps = framerate;
    recordedChunks = [];

    console.log(`[Offscreen] Starting recording, format: ${format}, fps: ${framerate}, resolution: ${resolution}, mic: ${mic}`);

    const videoConstraints: MediaTrackConstraints & { cursor: string } = {
      cursor: 'always',
      frameRate: framerate,
    };
    if (resolution !== 'native') {
      const height = parseInt(resolution, 10);
      videoConstraints.height = { ideal: height };
      videoConstraints.width = { ideal: Math.round(height * (16 / 9)) };
    }

    // Always record in WebM (native), convert to MP4/GIF after if needed
    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      audio: true,
      video: videoConstraints,
    } as DisplayMediaStreamOptions);

    // Mix microphone audio if requested
    let stream: MediaStream;
    if (mic) {
      try {
        micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioContext = new AudioContext();
        // Resume in case AudioContext starts suspended (no direct user gesture in offscreen)
        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }
        const dest = audioContext.createMediaStreamDestination();

        // Add display audio tracks if present
        const displayAudioTracks = displayStream.getAudioTracks();
        console.log('[Offscreen] Display audio tracks:', displayAudioTracks.length);
        if (displayAudioTracks.length > 0) {
          const displaySource = audioContext.createMediaStreamSource(
            new MediaStream(displayAudioTracks)
          );
          displaySource.connect(dest);
        }

        // Add mic audio
        const micSource = audioContext.createMediaStreamSource(micStream);
        micSource.connect(dest);

        // Combine video from display + mixed audio
        stream = new MediaStream([
          ...displayStream.getVideoTracks(),
          ...dest.stream.getAudioTracks(),
        ]);
        console.log('[Offscreen] Mic mixed into audio stream, audio tracks:', stream.getAudioTracks().length);
      } catch (e) {
        console.warn('[Offscreen] Mic access denied, recording without mic:', e);
        stream = displayStream;
      }
    } else {
      stream = displayStream;
    }

    console.log('[Offscreen] Final stream - video tracks:', stream.getVideoTracks().length, 'audio tracks:', stream.getAudioTracks().length);

    const mimeType = getMimeTypeForFormat(format);
    console.log('[Offscreen] Using mime type:', mimeType, 'bitrate:', bitrate);

    mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: bitrate,
    });

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        recordedChunks.push(event.data);
      }
    };

    mediaRecorder.onstop = async () => {
      console.log('[Offscreen] Recording stopped, chunks:', recordedChunks.length);

      // Stop all tracks
      stream.getTracks().forEach((track) => track.stop());
      displayStream.getTracks().forEach((track) => track.stop());
      if (micStream) {
        micStream.getTracks().forEach((track) => track.stop());
        micStream = null;
      }
      if (audioContext) {
        audioContext.close();
        audioContext = null;
      }

      // Create WebM blob
      const webmBlob = new Blob(recordedChunks, { type: mimeType });
      console.log('[Offscreen] WebM blob size:', webmBlob.size);

      if (requestedFormat === 'mp4' || requestedFormat === 'gif') {
        await convertAndSave(webmBlob, requestedFormat, recordingFps);
      } else {
        await saveBlob(webmBlob, 'webm');
      }

    };

    mediaRecorder.onerror = (event) => {
      console.error('[Offscreen] MediaRecorder error:', event);
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'recording-error',
        error: 'Recording failed',
      });
    };

    mediaRecorder.start(1000);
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
    console.log('[Offscreen] Stop requested');
  }
}

async function convertAndSave(webmBlob: Blob, targetFormat: string, fps: number = 60): Promise<void> {
  console.log('[Offscreen] convertAndSave called, blob size:', webmBlob.size, 'target:', targetFormat, 'fps:', fps);

  const formatLabel = targetFormat.toUpperCase();

  try {
    console.log('[Offscreen] Notifying background of conversion start');
    chrome.runtime.sendMessage({
      target: 'background',
      type: 'conversion-progress',
      phase: 'converting',
      progress: 0,
      message: `Converting to ${formatLabel}...`,
    });

    console.log(`[Offscreen] Calling convertWebM, target: ${targetFormat}...`);
    const onProgress = (progress: { phase: string; progress?: number; message?: string }) => {
      console.log('[Offscreen] Conversion progress:', progress);
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'conversion-progress',
        ...progress,
      });
    };
    const outputBlob = targetFormat === 'gif'
      ? await convertWebMToGIF(webmBlob, fps, onProgress)
      : await convertWebMToMP4(webmBlob, fps, onProgress);

    console.log(`[Offscreen] Conversion complete, ${formatLabel} blob size:`, outputBlob.size);
    await saveBlob(outputBlob, targetFormat);

  } catch (e) {
    console.error('[Offscreen] Conversion failed:', e);
    chrome.runtime.sendMessage({
      target: 'background',
      type: 'conversion-error',
      error: e instanceof Error ? e.message : 'Conversion failed',
      fallback: true,
    });
    console.log('[Offscreen] Falling back to WebM');
    await saveBlob(webmBlob, 'webm');
  }
}

async function saveBlob(blob: Blob, format: string): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `recording-${timestamp}.${format}`;
  const blobUrl = URL.createObjectURL(blob);

  try {
    console.log('[Offscreen] Triggering download:', filename);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

    chrome.runtime.sendMessage({
      target: 'background',
      type: 'recording-complete',
      path: filename,
      format,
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
}

function getMimeTypeForFormat(format: string): string {
  if (format === 'webm-vp8') {
    const vp8 = 'video/webm;codecs=vp8,opus';
    if (MediaRecorder.isTypeSupported(vp8)) {
      return vp8;
    }
    console.warn('[Offscreen] VP8 not supported, falling back');
  }

  // MP4 and webm-vp9 both prefer VP9 for recording (MP4 converts after)
  const preferred = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  for (const type of preferred) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return 'video/webm';
}
