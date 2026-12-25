export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The largest picture that no client or model makes smaller: 1568 pixels on the long side and 1568 tiles of 28 pixels. That
 * is the limit of the Claude models before 4.7. Newer ones (2576 pixels, 4784 tiles), Codex (2048 pixels, 2500 tiles of 32)
 * and Gemini take more.
 */
const MAX_EDGE = 1568;
const MAX_TILES = 1568;
const TILE = 28;

/** How many times smaller a picture has to be shown. In hundredths: an agent copies the number and sends it back. */
export function timesTooLarge(width: number, height: number): number {
  for (let hundredths = 100; ; hundredths++) {
    const [w, h] = [width, height].map((side) => Math.round((side * 100) / hundredths));
    if (Math.max(w, h) <= MAX_EDGE && Math.ceil(w / TILE) * Math.ceil(h / TILE) <= MAX_TILES) return hundredths / 100;
  }
}

export async function decodeImage(base64: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(`data:application/octet-stream;base64,${base64}`)).blob());
}

/** The part `from` of an image as a new picture of this size, as base64. */
export async function redraw(image: ImageBitmap, from: Area, width: number, height: number, format: 'png' | 'jpeg', quality?: number): Promise<string> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, from.x, from.y, from.width, from.height, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: `image/${format}`, ...(quality ? { quality: quality / 100 } : {}) });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

interface PictureOptions {
  /** Pixels of this picture per CSS pixel. */
  scale?: number;
  format?: 'png' | 'jpeg';
  quality?: number;
  /** For a file, which no model looks at. */
  fullSize?: boolean;
}

/** A picture the way an agent gets it: small enough that every pixel arrives, and with the number that turns its pixels into CSS pixels. */
export async function forAgent(base64: string, { scale = 1, format = 'png', quality, fullSize = false }: PictureOptions = {}) {
  const image = await decodeImage(base64);
  const times = fullSize ? 1 : timesTooLarge(image.width, image.height);
  const width = Math.max(1, Math.round(image.width / times));
  const height = Math.max(1, Math.round(image.height / times));
  const whole = { x: 0, y: 0, width: image.width, height: image.height };
  return {
    imageSize: [width, height],
    cssPerPixel: Number((times / scale).toFixed(4)),
    base64: times === 1 ? base64 : await redraw(image, whole, width, height, format, quality),
    mimeType: `image/${format}`,
  };
}
