import { readFile, readdir, stat } from 'node:fs/promises';
import * as nodePath from 'node:path';
import { unzipSync } from 'fflate';
import { err, ok, type Result } from '../../domain/result.js';
import { ioError, parseError, type AppError } from '../../domain/errors.js';
import type { ArchiveComparison, ArchiveEntry } from '../../domain/types.js';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of data) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function normalize(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\/+/, '');
}

async function fromDirectory(root: string): Promise<Map<string, ArchiveEntry>> {
  const entries = new Map<string, ArchiveEntry>();
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const items = await readdir(directory, { withFileTypes: true });
    for (const item of items) {
      const absolute = nodePath.join(directory, item.name);
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.isDirectory()) {
        entries.set(`${relative}/`, { name: relative, size: 0, crc32: 0, directory: true });
        await walk(absolute, relative);
      } else if (item.isFile()) {
        const data = await readFile(absolute);
        entries.set(relative, {
          name: relative,
          size: data.length,
          crc32: crc32(data),
          directory: false,
        });
      }
    }
  };
  await walk(root, '');
  return entries;
}

async function readEntries(path: string): Promise<Result<Map<string, ArchiveEntry>, AppError>> {
  try {
    if (path.toLowerCase().endsWith('.zip')) {
      const files = unzipSync(await readFile(path));
      const entries = new Map<string, ArchiveEntry>();
      for (const [name, data] of Object.entries(files)) {
        const relative = normalize(name);
        if (relative.length === 0) continue;
        const directory = name.endsWith('/') || data.length === 0;
        entries.set(relative, {
          name: relative.replace(/\/$/, ''),
          size: data.length,
          crc32: directory ? 0 : crc32(data),
          directory,
        });
      }
      return ok(entries);
    }
    if ((await stat(path)).isDirectory()) return ok(await fromDirectory(path));
    return err(parseError(`不是 ZIP 或目录: ${path}`));
  } catch (cause) {
    return err(ioError(path, cause instanceof Error ? cause.message : String(cause)));
  }
}

export async function compareArchives(
  leftPath: string,
  rightPath: string,
): Promise<Result<ArchiveComparison, AppError>> {
  const left = await readEntries(leftPath);
  if (!left.ok) return left;
  const right = await readEntries(rightPath);
  if (!right.ok) return right;
  const names = [...new Set([...left.value.keys(), ...right.value.keys()])].sort((a, b) =>
    a.localeCompare(b, 'zh-CN'),
  );
  const entries = names.map((name) => {
    const leftEntry = left.value.get(name) ?? null;
    const rightEntry = right.value.get(name) ?? null;
    let status: ArchiveComparison['entries'][number]['status'];
    if (!leftEntry) status = 'rightOnly';
    else if (!rightEntry) status = 'leftOnly';
    else if (leftEntry.directory !== rightEntry.directory) status = 'typeChanged';
    else if (leftEntry.crc32 === rightEntry.crc32 && leftEntry.size === rightEntry.size)
      status = 'equal';
    else status = 'modified';
    return { name: name.replace(/\/$/, ''), status, left: leftEntry, right: rightEntry };
  });
  const summary = entries.reduce(
    (acc, entry) => {
      acc[entry.status] += 1;
      return acc;
    },
    { equal: 0, modified: 0, leftOnly: 0, rightOnly: 0, typeChanged: 0 },
  );
  return ok({ leftPath, rightPath, entries, summary });
}
