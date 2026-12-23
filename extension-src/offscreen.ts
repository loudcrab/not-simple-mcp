// Not Simple MCP v2.3 — Offscreen Document (SW Keepalive, WebAudio Synth, GIF Encoder & WebM Screencast Recorder)
import type { GifFrame, OffscreenMessage, SoundKind } from './shared/messages.ts';

interface GifEncoder {
  addFrame(source: CanvasRenderingContext2D, options: { copy: boolean; delay: number }): void;
  on(event: 'finished', done: (blob: Blob) => void): void;
  render(): void;
}

declare global {
  /** Vendored gif.js. */
  var GIF: new (options: Record<string, unknown>) => GifEncoder;
}

interface ToneProfile {
  wave: OscillatorType;
  patterns: Record<SoundKind, { f: number; delay: number; dur: number }[]>;
}

interface GifOptions {
  showClickIndicators?: boolean;
  showDragPaths?: boolean;
  showActionLabels?: boolean;
  showProgressBar?: boolean;
  showWatermark?: boolean;
  quality?: number;
  repeat?: number;
}

type MessageOf<T extends OffscreenMessage['type']> = Extract<OffscreenMessage, { type: T }>;

(function () {
  // 1. Service Worker Keepalive every 20 seconds
  setInterval(() => {
    chrome.runtime.sendMessage({ type: 'KEEPALIVE_PING', ts: Date.now() }).catch(() => {});
  }, 20000);

  // 2. Synthesized WebAudio Notification Chime Engine (Configurable Tones & Volume)
  let audioCtx: AudioContext | null = null;

  const TONE_PROFILES: Record<string, ToneProfile> = {
    chime: {
      wave: 'sine',
      patterns: {
        action_required: [
          { f: 523.25, delay: 0, dur: 0.22 },
          { f: 659.25, delay: 0.1, dur: 0.24 },
          { f: 783.99, delay: 0.2, dur: 0.34 },
        ],
        complete: [
          { f: 587.33, delay: 0, dur: 0.22 },
          { f: 880.0, delay: 0.11, dur: 0.3 },
        ],
        error: [
          { f: 392.0, delay: 0, dur: 0.2 },
          { f: 293.66, delay: 0.12, dur: 0.3 },
        ],
      },
    },
    bell: {
      wave: 'triangle',
      patterns: {
        action_required: [
          { f: 880.0, delay: 0, dur: 0.26 },
          { f: 1174.66, delay: 0.12, dur: 0.38 },
        ],
        complete: [
          { f: 783.99, delay: 0, dur: 0.24 },
          { f: 1046.5, delay: 0.11, dur: 0.35 },
        ],
        error: [
          { f: 329.63, delay: 0, dur: 0.22 },
          { f: 246.94, delay: 0.14, dur: 0.32 },
        ],
      },
    },
    pulse: {
      wave: 'sine',
      patterns: {
        action_required: [
          { f: 440.0, delay: 0, dur: 0.14 },
          { f: 440.0, delay: 0.18, dur: 0.18 },
        ],
        complete: [{ f: 659.25, delay: 0, dur: 0.22 }],
        error: [
          { f: 220.0, delay: 0, dur: 0.16 },
          { f: 196.0, delay: 0.18, dur: 0.24 },
        ],
      },
    },
    ping: {
      wave: 'sine',
      patterns: {
        action_required: [{ f: 987.77, delay: 0, dur: 0.18 }],
        complete: [{ f: 1174.66, delay: 0, dur: 0.15 }],
        error: [{ f: 311.13, delay: 0, dur: 0.22 }],
      },
    },
    arcade: {
      wave: 'square',
      patterns: {
        action_required: [
          { f: 523.25, delay: 0, dur: 0.09 },
          { f: 659.25, delay: 0.08, dur: 0.09 },
          { f: 783.99, delay: 0.16, dur: 0.18 },
        ],
        complete: [
          { f: 587.33, delay: 0, dur: 0.09 },
          { f: 880.0, delay: 0.08, dur: 0.16 },
        ],
        error: [
          { f: 293.66, delay: 0, dur: 0.11 },
          { f: 220.0, delay: 0.11, dur: 0.18 },
        ],
      },
    },
  };

  function playSound({ kind, tone, volume }: MessageOf<'PLAY_NOTIFICATION_SOUND'>) {
    try {
      const clampedVol = Math.max(0, Math.min(1, volume));
      if (clampedVol <= 0.005) return;

      audioCtx ??= new AudioContext();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      const profile = TONE_PROFILES[tone] || TONE_PROFILES.chime;
      const notes = profile.patterns[kind] || profile.patterns.complete;
      const peakGain = Math.max(0.02, clampedVol * (profile.wave === 'square' ? 0.22 : 0.48));
      const now = audioCtx.currentTime;

      for (const note of notes) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const t0 = now + note.delay;
        osc.type = profile.wave;
        osc.frequency.setValueAtTime(note.f, t0);
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(peakGain, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + note.dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t0);
        osc.stop(t0 + note.dur + 0.02);
      }
    } catch (e) {
      console.warn('[Offscreen Audio]', e);
    }
  }

  // 3. GIF Overlay Drawing Helpers
  function loadImage(dataUrl: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err);
      img.src = dataUrl;
    });
  }

  function drawClickIndicator(ctx: CanvasRenderingContext2D, x: number, y: number) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 22, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  }

  function drawDragPath(ctx: CanvasRenderingContext2D, start: number[], end: number[]) {
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([6, 4]);
    ctx.moveTo(start[0], start[1]);
    ctx.lineTo(end[0], end[1]);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);

    const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
    const headLen = 12;
    ctx.beginPath();
    ctx.moveTo(end[0], end[1]);
    ctx.lineTo(end[0] - headLen * Math.cos(angle - Math.PI / 6), end[1] - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(end[0] - headLen * Math.cos(angle + Math.PI / 6), end[1] - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fillStyle = '#f43f5e';
    ctx.fill();
    ctx.restore();
  }

  function drawActionLabel(ctx: CanvasRenderingContext2D, text: string, width: number, height: number) {
    if (!text) return;
    ctx.save();
    ctx.font = 'bold 14px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const metrics = ctx.measureText(text);
    const padX = 14;
    const boxW = Math.min(width - 40, metrics.width + padX * 2);
    const boxH = 30;
    const x = (width - boxW) / 2;
    const y = height - boxH - 18;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width / 2, y + boxH / 2);
    ctx.restore();
  }

  function drawProgressBar(ctx: CanvasRenderingContext2D, index: number, total: number, width: number, height: number) {
    if (total <= 1) return;
    ctx.save();
    const progress = (index + 1) / total;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.5)';
    ctx.fillRect(0, height - 5, width, 5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, height - 5, Math.round(width * progress), 5);
    ctx.restore();
  }

  function drawWatermark(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.save();
    const text = '⚡ Not Simple MCP';
    ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const w = ctx.measureText(text).width + 16;
    const h = 22;
    const x = width - w - 12;
    const y = height - h - 14;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 6);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + h / 2);
    ctx.restore();
  }

  async function generateGif({ frames, options }: { frames: GifFrame[]; options: GifOptions }) {

    if (!frames.length) {
      throw new Error('No recorded frames available to generate GIF.');
    }

    const {
      showClickIndicators = true,
      showDragPaths = true,
      showActionLabels = true,
      showProgressBar = true,
      showWatermark = true,
      quality = 10,
      repeat = 0,
    } = options;

    const firstImg = await loadImage(frames[0].dataUrl);
    const width = firstImg.width || 1280;
    const height = firstImg.height || 800;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

    const gif = new GIF({
      workers: 2,
      quality,
      width,
      height,
      repeat,
      workerScript: chrome.runtime.getURL('gif.worker.js'),
    });

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const img = i === 0 ? firstImg : await loadImage(f.dataUrl);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      if (showDragPaths && f.startCoordinate && f.coordinate) {
        drawDragPath(ctx, f.startCoordinate, f.coordinate);
      } else if (showClickIndicators && f.coordinate) {
        drawClickIndicator(ctx, f.coordinate[0], f.coordinate[1]);
      }

      if (showActionLabels && f.label) {
        drawActionLabel(ctx, f.label, width, height);
      }
      if (showWatermark) {
        drawWatermark(ctx, width, height);
      }
      if (showProgressBar) {
        drawProgressBar(ctx, i, frames.length, width, height);
      }

      gif.addFrame(ctx, { copy: true, delay: f.delay || 850 });
    }

    return new Promise<object>((resolve, reject) => {
      gif.on('finished', (blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          resolve({
            base64,
            byteLength: blob.size,
            width,
            height,
            frameCount: frames.length,
          });
        };
        reader.onerror = () => reject(new Error('Failed to read generated GIF blob'));
        reader.readAsDataURL(blob);
      });
      gif.render();
    });
  }

  interface ScreencastSession {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    stream: MediaStream;
    recorder: MediaRecorder;
    chunks: Blob[];
    frameCount: number;
    startedAt: number;
    drawChain: Promise<void>;
  }

  const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

  // 4. WebM Screencast Video Recorder (CDP Page.screencastFrame -> Canvas -> MediaRecorder)
  const screencastSessions = new Map<number, ScreencastSession>();

  function pickWebmMimeType() {
    if (typeof MediaRecorder === 'undefined') return '';
    for (const candidate of [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ]) {
      if (MediaRecorder.isTypeSupported(candidate)) return candidate;
    }
    return '';
  }

  function startScreencastEncoder({ tabId, width, height, fps }: MessageOf<'SCREENCAST_START'>) {
    const existing = screencastSessions.get(tabId);
    if (existing) {
      try {
        existing.recorder.stop();
      } catch {}
      screencastSessions.delete(tabId);
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(160, width);
    canvas.height = Math.max(120, height);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const mimeType = pickWebmMimeType();
    if (!mimeType) {
      throw new Error('MediaRecorder video/webm is not supported in this Chromium build');
    }

    const stream = canvas.captureStream(Math.min(60, Math.max(5, fps)));
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 2_800_000,
    });
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.start(250);

    screencastSessions.set(tabId, {
      canvas,
      ctx,
      stream,
      recorder,
      chunks,
      frameCount: 0,
      startedAt: Date.now(),
      drawChain: Promise.resolve(),
    });
    return { started: true, tabId, width: canvas.width, height: canvas.height, mimeType };
  }

  function pushScreencastFrame({ tabId, data, format = 'jpeg' }: MessageOf<'SCREENCAST_FRAME'>) {
    const sess = screencastSessions.get(tabId);
    if (!sess || !data) return false;
    const dataUrl = `data:image/${format};base64,${data}`;
    sess.drawChain = sess.drawChain
      .then(async () => {
        const img = await loadImage(dataUrl);
        if (sess.frameCount === 0 && img.width > 0 && img.height > 0) {
          sess.canvas.width = img.width;
          sess.canvas.height = img.height;
        }
        sess.ctx.drawImage(img, 0, 0, sess.canvas.width, sess.canvas.height);
        sess.frameCount++;
      })
      .catch(() => {});
    return true;
  }

  async function stopScreencastEncoder({ tabId }: MessageOf<'SCREENCAST_STOP'>) {
    const sess = screencastSessions.get(tabId);
    if (!sess) {
      throw new Error(`No active screencast encoder for tab ${tabId}`);
    }
    screencastSessions.delete(tabId);
    await sess.drawChain;

    return new Promise<object>((resolve, reject) => {
      const finish = () => {
        try {
          sess.stream.getTracks().forEach((t) => t.stop());
        } catch {}
        const blob = new Blob(sess.chunks, { type: 'video/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          resolve({
            base64,
            mimeType: 'video/webm',
            byteLength: blob.size,
            width: sess.canvas.width,
            height: sess.canvas.height,
            frameCount: sess.frameCount,
            durationMs: Date.now() - sess.startedAt,
          });
        };
        reader.onerror = () => reject(new Error('Failed to encode WebM screencast blob'));
        reader.readAsDataURL(blob);
      };
      sess.recorder.onstop = finish;
      try {
        if (sess.recorder.state !== 'inactive') sess.recorder.stop();
        else finish();
      } catch (err) {
        reject(err);
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg: OffscreenMessage | undefined, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'PLAY_NOTIFICATION_SOUND') {
      playSound(msg);
      sendResponse({ success: true });
      return false;
    }

    if (msg.type === 'GENERATE_GIF') {
      generateGif(msg)
        .then((res) => sendResponse({ success: true, ...res }))
        .catch((err) =>
          sendResponse({
            success: false,
            error: messageOf(err),
          })
        );
      return true;
    }

    if (msg.type === 'SCREENCAST_START') {
      try {
        const res = startScreencastEncoder(msg);
        sendResponse({ success: true, ...res });
      } catch (err) {
        sendResponse({ success: false, error: messageOf(err) });
      }
      return false;
    }

    if (msg.type === 'SCREENCAST_FRAME') {
      const ok = pushScreencastFrame(msg);
      sendResponse({ success: ok });
      return false;
    }

    if (msg.type === 'SCREENCAST_STOP') {
      stopScreencastEncoder(msg)
        .then((res) => sendResponse({ success: true, ...res }))
        .catch((err) => sendResponse({ success: false, error: messageOf(err) }));
      return true;
    }

    if (msg.type === 'SCREENCAST_ABORT') {
      const sess = screencastSessions.get(msg.tabId);
      if (sess) {
        screencastSessions.delete(msg.tabId);
        try {
          if (sess.recorder.state !== 'inactive') sess.recorder.stop();
        } catch {}
        try {
          sess.stream.getTracks().forEach((t) => t.stop());
        } catch {}
      }
      sendResponse({ success: true });
      return false;
    }

    return false;
  });
})();
