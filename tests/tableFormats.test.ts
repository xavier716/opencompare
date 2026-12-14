import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import * as XLSX from '@e965/xlsx';
import { zipSync, strToU8 } from 'fflate';
import { indexesFrom } from '../src/cli/options.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isDbf, readDbf } from '../src/core/table/dbf.js';
import {
  compareTables,
  detectDelimiter,
  headerRowIndex,
  listSheets,
  pairByKey,
  pairPositionally,
  readTable,
} from '../src/core/table/tableCompare.js';
import { containerKind } from '../src/core/table/spreadsheet.js';

let directory: string;
const pathOf = (name: string): string => nodePath.join(directory, name);

interface FieldSpec {
  readonly name: string;
  readonly type: string;
  readonly length: number;
  readonly decimals?: number;
}

const GBK = {
  // Verified against the GB18030 decoder: 中 = D6D0, 文 = CEC4.
  chinese: Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]),
  // 行 = D0D0, 表 = B1ED.
  ledger: Uint8Array.from([0xd0, 0xd0, 0xb1, 0xed]),
};

const ascii = (value: string): Uint8Array => Uint8Array.from(Buffer.from(value, 'latin1'));

/**
 * Build an xBase file byte by byte so the reader is tested against the on-disk
 * specification rather than against another library's writer.
 */
function buildDbf(
  fields: readonly FieldSpec[],
  records: readonly (readonly Uint8Array[])[],
  options: {
    readonly version?: number;
    readonly deleted?: readonly number[];
    readonly vfp?: boolean;
  } = {},
): Buffer {
  const backlink = options.vfp ? 263 : 0;
  const headerSize = 32 + fields.length * 32 + 1 + backlink;
  const recordSize = 1 + fields.reduce((sum, field) => sum + field.length, 0);
  const header = Buffer.alloc(headerSize, 0);
  header[0] = options.version ?? 0x03;
  header[1] = 26;
  header[2] = 12;
  header[3] = 11;
  header.writeUInt32LE(records.length, 4);
  header.writeUInt16LE(headerSize, 8);
  header.writeUInt16LE(recordSize, 10);
  fields.forEach((field, index) => {
    const base = 32 + index * 32;
    header.write(field.name, base, 'latin1');
    header[base + 11] = field.type.charCodeAt(0);
    header[base + 16] = field.length;
    header[base + 17] = field.decimals ?? 0;
  });
  header[32 + fields.length * 32] = 0x0d;
  const body = Buffer.alloc(records.length * recordSize + 1, 0x20);
  const deleted = new Set(options.deleted ?? []);
  records.forEach((values, record) => {
    const start = record * recordSize;
    body[start] = deleted.has(record) ? 0x2a : 0x20;
    let cursor = 1;
    values.forEach((value, index) => {
      const length = fields[index]!.length;
      const numeric = fields[index]!.type === 'N';
      const at = start + cursor + (numeric ? length - value.length : 0);
      body.set(value, at);
      cursor += length;
    });
  });
  body[records.length * recordSize] = 0x1a;
  return Buffer.concat([header, body]);
}

const VALUATION_FIELDS: readonly FieldSpec[] = [
  { name: 'FfDate', type: 'D', length: 8 },
  { name: 'KMMC', type: 'C', length: 8 },
  { name: 'Amount', type: 'N', length: 12, decimals: 2 },
  { name: 'Flag', type: 'L', length: 1 },
];

function valuationRecords(amount: string): (readonly Uint8Array[])[] {
  return [
    [ascii('20261211'), GBK.chinese, ascii(amount), ascii('T')],
    [ascii('20261211'), GBK.ledger, ascii('0.01'), ascii('F')],
  ];
}

beforeAll(async () => {
  directory = await mkdtemp(nodePath.join(tmpdir(), 'opencompare-formats-'));
  // The ESM build of the parser cannot require `fs`; it must be handed in.
  XLSX.set_fs(await import('node:fs'));
  await writeFile(pathOf('left.dbf'), buildDbf(VALUATION_FIELDS, valuationRecords('1069646.80')));
  await writeFile(pathOf('right.dbf'), buildDbf(VALUATION_FIELDS, valuationRecords('1069646.81')));
  await writeFile(
    pathOf('deleted.dbf'),
    buildDbf(VALUATION_FIELDS, valuationRecords('9.99'), { deleted: [1] }),
  );
  await writeFile(
    pathOf('vfp.dbf'),
    buildDbf(VALUATION_FIELDS, valuationRecords('1.00'), { version: 0x30, vfp: true }),
  );
  await writeFile(pathOf('fake.dbf'), 'name,type,length\nnothing,like,a,dbf\n');

  const report = [
    ['证券投资基金估值表', '', ''],
    ['估值日期：2026-12-11', '', '单位净值：1.0000'],
    ['科目代码', '科目名称', '成本'],
    ['1002', '银行存款', { t: 'n', v: 773655.28, z: '#,##0.00' }],
    ['1103', '交易性债券投资', { t: 'n', v: 15, z: '#,##0.00' }],
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(report), 'Sheet1');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['k'], ['v']]), '第二表');
  XLSX.writeFile(workbook, pathOf('left.xls'), { bookType: 'biff8' });
  XLSX.writeFile(workbook, pathOf('left.xlsx'));
  const changed = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    changed,
    XLSX.utils.aoa_to_sheet([
      ['证券投资基金估值表', '', ''],
      ['估值日期：2026-12-11', '', '单位净值：1.0000'],
      ['科目代码', '科目名称', '成本'],
      ['1002', '银行存款', { t: 'n', v: 773655.28, z: '#,##0.00' }],
      ['1103', '交易性债券投资', { t: 'n', v: 16, z: '#,##0.00' }],
    ]),
    'Sheet1',
  );
  XLSX.writeFile(changed, pathOf('right.xls'), { bookType: 'biff8' });

  await writeFile(
    pathOf('gbk.csv'),
    Buffer.concat([GBK.chinese, ascii(',amount\n'), GBK.ledger, ascii(',12.50\n')]),
  );
  await writeFile(
    pathOf('utf8-bom.csv'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('id,名称\n1,银行存款\n')]),
  );
  await writeFile(pathOf('semi.csv'), 'a;b;c\n1;2;3\n');
  await writeFile(
    pathOf('garbage.csv'),
    Buffer.concat([ascii('looks like text'), Buffer.from([0x00, 0x01, 0x02])]),
  );
  await writeFile(pathOf('plain.zip'), zipSync({ 'a.txt': strToU8('x') }));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('DBF tables', () => {
  it('recognises xBase files structurally and rejects look-alikes', async () => {
    const { readFile } = await import('node:fs/promises');
    expect(containerKind(await readFile(pathOf('left.dbf')))).toBe('dbf');
    expect(containerKind(await readFile(pathOf('fake.dbf')))).toBeNull();
    expect(containerKind(Buffer.from('plain text'))).toBeNull();
    expect(containerKind(Buffer.from([0x03, 0x00]))).toBeNull();
  });

  it('reads field names, GBK text, dates, numbers and logical flags', async () => {
    const result = await readTable(pathOf('left.dbf'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.headers).toEqual(['FfDate', 'KMMC', 'Amount', 'Flag']);
    expect(result.value.rows).toEqual([
      ['2026-12-11', '中文', '1069646.80', 'T'],
      ['2026-12-11', '行表', '0.01', 'F'],
    ]);
    expect(result.value.sheets).toBeUndefined();
  });

  it('hides deleted records and accepts the Visual FoxPro header shape', async () => {
    const deleted = await readTable(pathOf('deleted.dbf'));
    expect(deleted.ok && deleted.value.rows).toHaveLength(1);
    expect(deleted.ok && deleted.value.rows[0]?.[2]).toBe('9.99');
    const vfp = await readTable(pathOf('vfp.dbf'));
    expect(vfp.ok && vfp.value.rows).toHaveLength(2);
  });

  it('renders binary field types and blank values', async () => {
    const int32 = (value: number): Buffer => {
      const buffer = Buffer.alloc(4);
      buffer.writeInt32LE(value, 0);
      return buffer;
    };
    const double = (value: number): Buffer => {
      const buffer = Buffer.alloc(8);
      buffer.writeDoubleLE(value, 0);
      return buffer;
    };
    const currency = (value: bigint): Buffer => {
      const buffer = Buffer.alloc(8);
      buffer.writeBigInt64LE(value, 0);
      return buffer;
    };
    // Days since 0001-01-01, computed independently of the reader's constant.
    const days = Math.round((Date.UTC(2026, 11, 11) - Date.UTC(2000, 0, 1)) / 86_400_000) + 730_120;
    const dateTime = (day: number, milliseconds: number): Buffer => {
      const buffer = Buffer.alloc(8);
      buffer.writeUInt32LE(day, 0);
      buffer.writeUInt32LE(milliseconds, 4);
      return buffer;
    };
    const fields: readonly FieldSpec[] = [
      { name: 'Qty', type: 'I', length: 4 },
      { name: 'Price', type: 'B', length: 8 },
      { name: 'Cash', type: 'Y', length: 8 },
      { name: 'When', type: 'T', length: 8 },
      { name: 'Note', type: 'M', length: 10 },
    ];
    await writeFile(
      pathOf('binary.dbf'),
      buildDbf(fields, [
        [int32(42), double(1.5), currency(123_450n), dateTime(days, 3_723_000), ascii('7')],
        [int32(-7), double(-0.25), currency(-2n), dateTime(0, 0), ascii('')],
        [ascii('    '), ascii('        '), ascii('        '), ascii('        '), ascii('')],
      ]),
    );
    const result = await readTable(pathOf('binary.dbf'));
    expect(result.ok && result.value.rows).toEqual([
      ['42', '1.5', '12.3450', '2026-12-11 01:02:03', '(memo)'],
      ['-7', '-0.25', '-0.0002', '', ''],
      ['', '', '', '', ''],
    ]);
  });

  it('compares two DBF tables cell by cell', async () => {
    const result = await compareTables(pathOf('left.dbf'), pathOf('right.dbf'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary).toEqual({ equal: 1, modified: 1, leftOnly: 0, rightOnly: 0 });
    expect(result.value.rows[0]?.cells[2]).toMatchObject({
      status: 'modified',
      right: '1069646.81',
    });
    expect(
      (await listSheets(pathOf('left.dbf'))).ok && (await listSheets(pathOf('left.dbf'))).value,
    ).toEqual([]);
  });
});

describe('legacy and modern Excel workbooks', () => {
  it('identifies OLE2 and ZIP containers by content', async () => {
    const { readFile } = await import('node:fs/promises');
    expect(containerKind(await readFile(pathOf('left.xls')))).toBe('ole');
    expect(containerKind(await readFile(pathOf('left.xlsx')))).toBe('zip');
    expect(containerKind(await readFile(pathOf('plain.zip')))).toBe('zip');
  });

  it('reads a BIFF8 .xls with Chinese text and formatted numbers', async () => {
    const result = await readTable(pathOf('left.xls'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.headers).toEqual(['科目代码', '科目名称', '成本']);
    expect(result.value.rows).toEqual([
      ['证券投资基金估值表', '', ''],
      ['估值日期：2026-12-11', '', '单位净值：1.0000'],
      ['1002', '银行存款', '773,655.28'],
      ['1103', '交易性债券投资', '15.00'],
    ]);
    expect(result.value.sheets).toEqual(['Sheet1', '第二表']);
  });

  it('reads the same content from .xlsx and honours explicit header modes', async () => {
    const modern = await readTable(pathOf('left.xlsx'));
    expect(modern.ok && modern.value.headers).toEqual(['科目代码', '科目名称', '成本']);
    const forced = await readTable(pathOf('left.xlsx'), { header: true });
    expect(forced.ok && forced.value.headers).toEqual(['证券投资基金估值表', '列 2', '列 3']);
    const flat = await readTable(pathOf('left.xlsx'), { header: false });
    expect(flat.ok && flat.value.headers).toEqual(['列 1', '列 2', '列 3']);
    expect(flat.ok && flat.value.rows).toHaveLength(5);
  });

  it('selects worksheets and reports unknown ones', async () => {
    const sheets = await listSheets(pathOf('left.xls'));
    expect(sheets.ok && sheets.value).toEqual(['Sheet1', '第二表']);
    const second = await readTable(pathOf('left.xls'), { sheet: '第二表' });
    expect(second.ok && second.value.rows).toEqual([['v']]);
    const missing = await readTable(pathOf('left.xls'), { sheet: 'Nope' });
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.message).toContain('Nope');
  });

  it('compares two .xls reports and locates the changed amount', async () => {
    const result = await compareTables(pathOf('left.xls'), pathOf('right.xls'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary.modified).toBe(1);
    expect(result.value.rows.find((row) => row.status === 'modified')?.cells[2]).toMatchObject({
      left: '15.00',
      right: '16.00',
    });
  });

  it('rejects a ZIP that is not a workbook instead of showing garbage', async () => {
    const result = await readTable(pathOf('plain.zip'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('不是受支持的表格文件');
  });
});

describe('delimited text', () => {
  it('detects delimiters and decodes GBK and BOM-prefixed files', async () => {
    expect(detectDelimiter('a\tb,c\n')).toBe('\t');
    expect(detectDelimiter('a,b;c\n')).toBe(',');
    const semi = await readTable(pathOf('semi.csv'));
    expect(semi.ok && semi.value.headers).toEqual(['a', 'b', 'c']);
    const gbk = await readTable(pathOf('gbk.csv'));
    expect(gbk.ok && gbk.value.headers).toEqual(['中文', 'amount']);
    expect(gbk.ok && gbk.value.rows[0]).toEqual(['行表', '12.50']);
    const bom = await readTable(pathOf('utf8-bom.csv'));
    expect(bom.ok && bom.value.headers).toEqual(['id', '名称']);
    expect(bom.ok && bom.value.rows[0]?.[1]).toBe('银行存款');
  });

  it('refuses binary content and reports missing files', async () => {
    const garbage = await readTable(pathOf('garbage.csv'));
    expect(garbage.ok).toBe(false);
    if (garbage.ok) return;
    expect(garbage.error.message).toContain('不是文本文件');
    expect((await readTable(pathOf('missing.csv'))).ok).toBe(false);
    expect(isDbf(Buffer.from('name,type,length\nnothing,like,a,dbf\n'))).toBe(false);
    expect(readDbf('x.dbf', Buffer.from([0x03, 0x00])).ok).toBe(false);
  });
});

describe('row alignment', () => {
  it('keeps every row when keys repeat or are empty', () => {
    const left = [
      ['', 'a'],
      ['', 'b'],
      ['1', 'x'],
      ['', 'c'],
    ];
    const right = [
      ['', 'a'],
      ['', 'B'],
      ['1', 'x'],
      ['', 'c'],
    ];
    const pairs = pairByKey(left, right, [0]);
    expect(pairs).toHaveLength(4);
    // The three empty-key rows pair up in order, then the keyed row follows.
    expect(pairs.map((pair) => [pair.left?.[1], pair.right?.[1]])).toEqual([
      ['a', 'a'],
      ['b', 'B'],
      ['c', 'c'],
      ['x', 'x'],
    ]);
    // More rows on one side: the surplus is reported as one-sided, not dropped.
    expect(
      pairByKey(
        [['', 'a']],
        [
          ['', 'a'],
          ['', 'b'],
        ],
        [0],
      ),
    ).toEqual([
      { key: '', left: ['', 'a'], right: ['', 'a'] },
      { key: '', left: undefined, right: ['', 'b'] },
    ]);
    expect(pairByKey(left, right, [0], true).map((pair) => pair.key)).toEqual(['', '', '', '1']);
    expect(pairByKey(left, [], [0]).every((pair) => pair.right === undefined)).toBe(true);
    expect(pairPositionally([['a']], [['a'], ['b']]).map((pair) => pair.key)).toEqual(['1', '2']);
  });

  it('reports one row per input row for a keyed comparison', async () => {
    await writeFile(pathOf('dup-left.csv'), 'code,name\n,alpha\n,alpha\n,beta\n1,x\n');
    await writeFile(pathOf('dup-right.csv'), 'code,name\n,alpha\n,ALPHA\n,beta\n1,x\n');
    const result = await compareTables(pathOf('dup-left.csv'), pathOf('dup-right.csv'), {
      keyColumns: [0],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(4);
    expect(result.value.summary).toEqual({ equal: 3, modified: 1, leftOnly: 0, rightOnly: 0 });
  });
});

describe('command-line column options', () => {
  it('treats an absent or blank option as no columns rather than column 0', () => {
    expect(indexesFrom(undefined)).toEqual([]);
    expect(indexesFrom('')).toEqual([]);
    expect(indexesFrom(' , ')).toEqual([]);
    expect(indexesFrom('0')).toEqual([0]);
    expect(indexesFrom(' 0, 2 ')).toEqual([0, 2]);
    expect(indexesFrom('1,-3,2.5,x,4')).toEqual([1, 4]);
  });
});

describe('header detection', () => {
  it('picks the first fully populated row and falls back to the first row', () => {
    const report = [
      ['标题', '', ''],
      ['日期', '', '净值'],
      ['代码', '名称', '成本'],
      ['1', '2', '3'],
    ];
    expect(headerRowIndex(report)).toBe(2);
    expect(
      headerRowIndex([
        ['a', 'b'],
        ['1', '2'],
      ]),
    ).toBe(0);
    expect(headerRowIndex([['only']])).toBe(0);
    expect(headerRowIndex([])).toBe(0);
  });
});
