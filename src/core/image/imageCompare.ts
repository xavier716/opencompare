import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { err, ok, type Result } from '../../domain/result.js';
import { ioError, parseError, type AppError } from '../../domain/errors.js';
import type { ImageComparison } from '../../domain/types.js';

export interface ImageOptions {
  readonly tolerance?: number;
  readonly rotate?: 0 | 90 | 180 | 270;
  readonly flip?: 'none' | 'horizontal' | 'vertical';
}

interface Decoded {
  width: number;
  height: number;
  data: Uint8Array;
}

function decode(path: string, buffer: Buffer): Result<Decoded, AppError> {
  const lower = path.toLowerCase();
  try {
    if (lower.endsWith('.png')) {
      const png = PNG.sync.read(buffer);
      return ok({ width: png.width, height: png.height, data: new Uint8Array(png.data) });
    }
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      const raw = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
      return ok({ width: raw.width, height: raw.height, data: new Uint8Array(raw.data) });
    }
    return err(parseError(`暂不支持的图片格式: ${path}（支持 PNG / JPEG）`));
  } catch (cause) {
    return err(ioError(path, cause instanceof Error ? cause.message : String(cause)));
  }
}

function transform(image: Decoded, options: ImageOptions): Decoded {
  let width = image.width;
  let height = image.height;
  let data = image.data;
  const rotations = ((options.rotate ?? 0) / 90) % 4;
  for (let turn = 0; turn < rotations; turn++) {
    const next = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const source = (y * width + x) * 4;
        const target = ((x + 1) * height - 1 - y) * 4;
        next.set(data.subarray(source, source + 4), target);
      }
    }
    data = next;
    [width, height] = [height, width];
  }
  if (options.flip === 'horizontal' || options.flip === 'vertical') {
    const next = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const source = (y * width + x) * 4;
        const nx = options.flip === 'horizontal' ? width - 1 - x : x;
        const ny = options.flip === 'vertical' ? height - 1 - y : y;
        const target = (ny * width + nx) * 4;
        next.set(data.subarray(source, source + 4), target);
      }
    }
    data = next;
  }
  return { width, height, data };
}

function toPng(image: Decoded): string {
  const png = new PNG({ width: image.width, height: image.height });
  png.data = Buffer.from(image.data);
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

function padded(image: Decoded, width: number, height: number): Decoded {
  if (image.width === width && image.height === height) return image;
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < Math.min(image.height, height); y++) {
    for (let x = 0; x < Math.min(image.width, width); x++) {
      const source = (y * image.width + x) * 4;
      data.set(image.data.subarray(source, source + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

export async function compareImages(
  leftPath: string,
  rightPath: string,
  options: ImageOptions = {},
): Promise<Result<ImageComparison, AppError>> {
  try {
    const leftRaw = decode(leftPath, await readFile(leftPath));
    if (!leftRaw.ok) return leftRaw;
    const rightRaw = decode(rightPath, await readFile(rightPath));
    if (!rightRaw.ok) return rightRaw;
    const left = transform(leftRaw.value, options);
    const right = transform(rightRaw.value, options);
    const width = Math.max(left.width, right.width);
    const height = Math.max(left.height, right.height);
    const leftPadded = padded(left, width, height);
    const rightPadded = padded(right, width, height);
    const overlay = new Uint8Array(width * height * 4);
    const tolerance = Math.max(0, Math.min(255, options.tolerance ?? 0));
    let changed = 0;
    for (let index = 0; index < width * height; index++) {
      const offset = index * 4;
      const delta =
        Math.abs(leftPadded.data[offset]! - rightPadded.data[offset]!) +
        Math.abs(leftPadded.data[offset + 1]! - rightPadded.data[offset + 1]!) +
        Math.abs(leftPadded.data[offset + 2]! - rightPadded.data[offset + 2]!) +
        Math.abs(leftPadded.data[offset + 3]! - rightPadded.data[offset + 3]!);
      const isChanged = delta > tolerance * 4;
      if (isChanged) {
        changed++;
        overlay[offset] = 239;
        overlay[offset + 1] = 68;
        overlay[offset + 2] = 68;
        overlay[offset + 3] = 255;
      } else {
        for (let channel = 0; channel < 3; channel++) {
          const value = leftPadded.data[offset + channel]!;
          overlay[offset + channel] = Math.round(value * 0.4 + 255 * 0.6);
        }
        overlay[offset + 3] = 255;
      }
    }
    return ok({
      leftPath,
      rightPath,
      width,
      height,
      leftWidth: left.width,
      leftHeight: left.height,
      rightWidth: right.width,
      rightHeight: right.height,
      changedPixels: changed,
      totalPixels: width * height,
      tolerance,
      left: toPng(leftPadded),
      right: toPng(rightPadded),
      overlay: toPng({ width, height, data: overlay }),
    });
  } catch (cause) {
    return err(ioError(leftPath, cause instanceof Error ? cause.message : String(cause)));
  }
}
