import { PNG } from 'pngjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as nodePath from 'node:path';

const here = nodePath.dirname(fileURLToPath(import.meta.url));
const out = nodePath.resolve(here, '..', 'build');
mkdirSync(out, { recursive: true });

function iconPng(size) {
  const png = new PNG({ width: size, height: size });
  const radius = size * 0.19;
  const divider = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = (y * size + x) * 4;
      const dx = Math.min(x, size - 1 - x);
      const dy = Math.min(y, size - 1 - y);
      const corner = Math.min(dx, dy);
      if (corner < radius && Math.hypot(radius - corner, radius - corner) > radius) {
        png.data[offset + 3] = 0;
        continue;
      }
      const inside = x > size * 0.12 && x < size * 0.88 && y > size * 0.14 && y < size * 0.86;
      const isLine = inside && (y % Math.max(3, Math.round(size * 0.12)) < Math.max(1, size * 0.035));
      let red, green, blue;
      if (Math.abs(x - divider) < Math.max(1, size * 0.018)) {
        [red, green, blue] = [255, 255, 255];
      } else if (x < divider) {
        [red, green, blue] = isLine ? [235, 243, 255] : [37, 99, 235];
      } else {
        [red, green, blue] = isLine ? [255, 244, 224] : [245, 158, 11];
      }
      if (!inside && Math.abs(x - divider) >= Math.max(1, size * 0.018)) {
        [red, green, blue] = [30, 41, 59];
      }
      png.data[offset] = red;
      png.data[offset + 1] = green;
      png.data[offset + 2] = blue;
      png.data[offset + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

const sizes = [16, 32, 48, 64, 128, 256];
const images = sizes.map((size) => ({ size, data: iconPng(size) }));
writeFileSync(nodePath.join(out, 'icon.png'), images[images.length - 1].data);

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
const directory = Buffer.alloc(16 * images.length);
let offset = 6 + directory.length;
images.forEach((image, index) => {
  const entry = 16 * index;
  directory[entry] = image.size === 256 ? 0 : image.size;
  directory[entry + 1] = image.size === 256 ? 0 : image.size;
  directory[entry + 2] = 0;
  directory[entry + 3] = 0;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(image.data.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += image.data.length;
});
writeFileSync(nodePath.join(out, 'icon.ico'), Buffer.concat([header, directory, ...images.map((image) => image.data)]));
console.log(`icon.ico generated (${sizes.length} sizes)`);
