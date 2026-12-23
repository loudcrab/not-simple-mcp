export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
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
