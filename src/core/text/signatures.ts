/**
 * Byte signatures shared by the encoding sniffer and the table reader.
 * Keeping the magic numbers in one place guarantees every module classifies
 * the same file the same way.
 */

const OLE_MAGIC = 'd0cf11e0a1b11ae1';
const ZIP_MAGICS: readonly string[] = ['504b0304', '504b0506', '504b0708'];

export const SIGNATURES: readonly (readonly [string, string])[] = [
  [OLE_MAGIC, 'OLE 复合文档（旧版 Office .xls/.doc/.ppt）'],
  ['504b0304', 'ZIP 容器（.xlsx/.docx/.zip 等）'],
  ['504b0506', 'ZIP 容器'],
  ['504b0708', 'ZIP 容器'],
  ['89504e470d0a1a0a', 'PNG 图片'],
  ['ffd8ff', 'JPEG 图片'],
  ['47494638', 'GIF 图片'],
  ['25504446', 'PDF 文档'],
  ['1f8b', 'gzip 压缩包'],
  ['526172211a07', 'RAR 压缩包'],
  ['377abcaf271c', '7z 压缩包'],
  ['53514c69746520666f726d6174203300', 'SQLite 数据库'],
];

export function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index++) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

export function startsWithHex(bytes: Uint8Array, hex: string): boolean {
  const length = hex.length / 2;
  if (bytes.length < length) return false;
  for (let index = 0; index < length; index++) {
    if (bytes[index] !== Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)) return false;
  }
  return true;
}

export function isOleContainer(bytes: Uint8Array): boolean {
  return startsWithHex(bytes, OLE_MAGIC);
}

export function isZipContainer(bytes: Uint8Array): boolean {
  return ZIP_MAGICS.some((magic) => startsWithHex(bytes, magic));
}
