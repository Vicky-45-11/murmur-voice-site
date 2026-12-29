// Prepares an audio file for transcription. Files under the per-request limit
// are sent as they are; longer ones are decoded in the browser, mixed to mono
// 16 kHz and split into WAV chunks that each fit in one request.

export interface AudioChunk {
  blob: Blob;
  /** Seconds from the start of the file, to offset timestamps. */
  offset: number;
}

export const DIRECT_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/x-m4a', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/flac', 'video/webm', 'video/mp4'];
const SAMPLE_RATE = 16000;
const CHUNK_SECONDS = 110; // 16 kHz × 16-bit × 110 s ≈ 3.5 MB, under the 4 MB limit
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

function encodeWav(samples: Float32Array, rate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function prepareAudio(file: Blob, maxBytes: number): Promise<{ chunks: AudioChunk[]; duration: number | null }> {
  const type = file.type.split(';')[0];
  if (file.size <= maxBytes && DIRECT_TYPES.includes(type)) return { chunks: [{ blob: file, offset: 0 }], duration: null };

  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const context = new Ctx();
  let decoded: AudioBuffer;
  try {
    decoded = await context.decodeAudioData(await file.arrayBuffer());
  } finally {
    context.close().catch(() => undefined);
  }
  const frames = Math.ceil(decoded.duration * SAMPLE_RATE);
  const offline = new OfflineAudioContext(1, frames, SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const mono = (await offline.startRendering()).getChannelData(0);
  const step = CHUNK_SECONDS * SAMPLE_RATE;
  const chunks: AudioChunk[] = [];
  for (let start = 0; start < mono.length; start += step) {
    chunks.push({ blob: encodeWav(mono.subarray(start, start + step), SAMPLE_RATE), offset: start / SAMPLE_RATE });
  }
  return { chunks, duration: decoded.duration };
}

export const _test = { encodeWav };
