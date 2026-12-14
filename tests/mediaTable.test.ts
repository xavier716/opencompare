import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { zipSync, strToU8 } from 'fflate';
import * as XLSX from '@e965/xlsx';
import { readTable, listSheets, compareTables } from '../src/core/table/tableCompare.js';
import { compareImages } from '../src/core/image/imageCompare.js';
import { compareArchives } from '../src/core/archive/archiveCompare.js';

let directory: string;
const pathOf = (name: string): string => nodePath.join(directory, name);

function pngBytes(changed: boolean, width = 8, height = 6): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 20;
    png.data[index + 1] = 80;
    png.data[index + 2] = 140;
    png.data[index + 3] = 255;
  }
  if (changed) {
    png.data[0] = 250;
    png.data[1] = 20;
    png.data[2] = 20;
  }
  return PNG.sync.write(png);
}

beforeAll(async () => {
  directory = await mkdtemp(nodePath.join(tmpdir(), 'opencompare-media-'));
  await writeFile(pathOf('left.csv'), 'id,name,amount\n1,alpha,10\n2,beta,20\n');
  await writeFile(pathOf('right.csv'), 'id,name,amount\n1,alpha,10\n2,beta,25\n3,gamma,30\n');
  await writeFile(pathOf('quoted.csv'), 'a,b\n"x, y","he said ""hi"""\n');
  await writeFile(pathOf('tab.tsv'), 'a\tb\n1\t2\n');
  await writeFile(pathOf('dates.csv'), 'id,date\n1,2024-01-01\n');
  await writeFile(pathOf('dates2.csv'), 'id,date\n1,2024-01-02\n');
  await writeFile(pathOf('left.png'), pngBytes(false));
  await writeFile(pathOf('right.png'), pngBytes(true));
  await writeFile(pathOf('wide.png'), pngBytes(false, 10, 8));
  await writeFile(pathOf('notes.txt'), 'not an image');
  await writeFile(
    pathOf('left.zip'),
    zipSync({ 'a.txt': strToU8('same'), 'dir/b.txt': strToU8('left') }),
  );
  await writeFile(
    pathOf('right.zip'),
    zipSync({ 'a.txt': strToU8('same'), 'dir/b.txt': strToU8('right') }),
  );
  await mkdir(pathOf('folder/dir'), { recursive: true });
  await writeFile(pathOf('folder/a.txt'), 'same');
  await writeFile(pathOf('folder/dir/b.txt'), 'changed');
  // The ESM build of the parser cannot require `fs`; it must be handed in.
  XLSX.set_fs(await import('node:fs'));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ['id', 'name'],
      [1, 'alpha'],
      [2, 'beta'],
    ]),
    'Data',
  );
  XLSX.writeFile(workbook, pathOf('left.xlsx'));
});

afterAll(async () => {
  await import('node:fs/promises').then((fs) => fs.rm(directory, { recursive: true, force: true }));
});

describe('table comparison', () => {
  it('reads CSV, quoted fields and TSV', async () => {
    const csv = await readTable(pathOf('left.csv'));
    expect(csv.ok && csv.value.headers).toEqual(['id', 'name', 'amount']);
    expect(csv.ok && csv.value.rows).toHaveLength(2);
    const quoted = await readTable(pathOf('quoted.csv'));
    expect(quoted.ok && quoted.value.rows[0]).toEqual(['x, y', 'he said "hi"']);
    const tsv = await readTable(pathOf('tab.tsv'));
    expect(tsv.ok && tsv.value.headers).toEqual(['a', 'b']);
    const noHeader = await readTable(pathOf('left.csv'), { header: false });
    expect(noHeader.ok && noHeader.value.headers[0]).toBe('列 1');
    expect(noHeader.ok && noHeader.value.rows).toHaveLength(3);
  });

  it('aligns by key columns and marks added, removed and modified rows', async () => {
    const result = await compareTables(pathOf('left.csv'), pathOf('right.csv'), {
      keyColumns: [0],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary).toEqual({ equal: 1, modified: 1, leftOnly: 0, rightOnly: 1 });
    expect(result.value.rows.find((row) => row.key === '3')?.status).toBe('rightOnly');
    expect(result.value.rows.find((row) => row.key === '2')?.cells[2]?.status).toBe('modified');
  });

  it('aligns positionally, sorts and respects numeric/date tolerance', async () => {
    const positional = await compareTables(pathOf('left.csv'), pathOf('right.csv'));
    expect(positional.ok && positional.value.summary.rightOnly).toBe(1);
    const tolerant = await compareTables(pathOf('left.csv'), pathOf('right.csv'), {
      keyColumns: [0],
      numericTolerance: 5,
      sort: true,
    });
    expect(tolerant.ok && tolerant.value.summary.modified).toBe(0);
    const dates = await compareTables(pathOf('dates.csv'), pathOf('dates2.csv'), {
      dateToleranceMs: 24 * 60 * 60 * 1000,
    });
    expect(dates.ok && dates.value.summary.equal).toBe(1);
  });

  it('hides unimportant columns and lists worksheet names', async () => {
    const hidden = await compareTables(pathOf('left.csv'), pathOf('right.csv'), {
      hiddenColumns: [2],
    });
    expect(hidden.ok && hidden.value.summary.modified).toBe(0);
    expect(hidden.ok && hidden.value.hiddenColumns).toEqual([2]);
    const sheets = await listSheets(pathOf('left.xlsx'));
    expect(sheets.ok && sheets.value).toEqual(['Data']);
    expect((await listSheets(pathOf('left.csv'))).ok).toBe(true);
  });

  it('compares Excel worksheets and reports parse failures', async () => {
    const result = await compareTables(pathOf('left.xlsx'), pathOf('left.xlsx'), {
      sheet: 'Data',
    });
    expect(result.ok && result.value.summary.equal).toBe(2);
    const missing = await compareTables(pathOf('left.xlsx'), pathOf('left.xlsx'), {
      sheet: 'Nope',
    });
    expect(missing.ok).toBe(false);
    expect((await readTable(pathOf('missing.csv'))).ok).toBe(false);
  });
});

describe('picture comparison', () => {
  it('detects changed pixels and produces three PNG images', async () => {
    const result = await compareImages(pathOf('left.png'), pathOf('right.png'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.changedPixels).toBe(1);
    expect(result.value.totalPixels).toBe(48);
    for (const key of ['left', 'right', 'overlay'] as const) {
      expect(result.value[key].startsWith('data:image/png;base64,')).toBe(true);
    }
  });

  it('applies tolerance, transforms and handles different sizes', async () => {
    const tolerant = await compareImages(pathOf('left.png'), pathOf('right.png'), {
      tolerance: 150,
    });
    expect(tolerant.ok && tolerant.value.changedPixels).toBe(0);
    const transformed = await compareImages(pathOf('left.png'), pathOf('left.png'), {
      rotate: 90,
      flip: 'horizontal',
    });
    expect(transformed.ok && transformed.value.width).toBe(6);
    expect(transformed.ok && transformed.value.height).toBe(8);
    const padded = await compareImages(pathOf('left.png'), pathOf('wide.png'));
    expect(padded.ok && padded.value.width).toBe(10);
    expect(padded.ok && padded.value.height).toBe(8);
  });

  it('rejects unsupported formats and missing files', async () => {
    expect((await compareImages(pathOf('notes.txt'), pathOf('left.png'))).ok).toBe(false);
    expect((await compareImages(pathOf('missing.png'), pathOf('left.png'))).ok).toBe(false);
  });
});

describe('archive comparison', () => {
  it('compares zip entries by CRC32 and size', async () => {
    const result = await compareArchives(pathOf('left.zip'), pathOf('right.zip'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary).toEqual({
      equal: 1,
      modified: 1,
      leftOnly: 0,
      rightOnly: 0,
      typeChanged: 0,
    });
    expect(result.value.entries.find((entry) => entry.name === 'dir/b.txt')?.status).toBe(
      'modified',
    );
  });

  it('compares a zip with a directory and rejects invalid inputs', async () => {
    const result = await compareArchives(pathOf('left.zip'), pathOf('folder'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary.modified).toBeGreaterThan(0);
    expect((await compareArchives(pathOf('notes.txt'), pathOf('left.zip'))).ok).toBe(false);
    expect((await compareArchives(pathOf('missing.zip'), pathOf('left.zip'))).ok).toBe(false);
  });
});
