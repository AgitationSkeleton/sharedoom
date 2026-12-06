// Reading .zip archives (idgames files come zipped): the central directory,
// then stored or deflated members through the browser's DecompressionStream.
// Old shrink/implode members are refused with a clear reason.

const dec = new TextDecoder('latin1');

export const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

/** The members of a zip: [{ name, method, size, csize, offset }] (folders left out). */
export function zipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip archive');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    if (!name.endsWith('/')) out.push({ name, method, size, csize, offset });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// The most one archive may unpack to (a zip bomb stops here, and at each member's own size).
export const MAX_UNPACKED = 512 * 1024 * 1024;

/** One member's bytes (at most its stated size, which is at most MAX_UNPACKED). */
export async function unzipEntry(bytes, e) {
  if (e.size > MAX_UNPACKED) throw new Error(`${e.name}: too big to unpack`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new Error('damaged zip archive');
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = bytes.subarray(start, start + e.csize);
  if (e.method === 0) return data.slice();
  if (e.method !== 8) throw new Error(`${e.name}: this zip uses an old compression method (${e.method}) the browser cannot unpack`);
  if (typeof DecompressionStream === 'undefined') throw new Error('this browser cannot unpack zip files');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  // read as it unpacks, never past the stated size: a member that would unpack to more is refused
  const out = new Uint8Array(e.size);
  const reader = stream.getReader();
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > e.size) throw new Error(`${e.name}: unpacked size does not match`);
      out.set(value, got);
      got += value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  if (got !== e.size) throw new Error(`${e.name}: unpacked size does not match`);
  return out;
}

/**
 * The game files and text files of an archive: { files: [{name, bytes}], texts: [{name, text}] }.
 * Game files are .wad and .deh members; texts are .txt members (licences, credits).
 */
export async function unpack(bytes, maxTexts = 40) {
  const files = [], texts = [];
  let total = 0;
  for (const e of zipEntries(bytes)) {
    const base = e.name.split(/[\/]/).pop();
    if (/\.(wad|deh|bex)$/i.test(base) && (total += e.size) > MAX_UNPACKED) throw new Error('This archive is too big to unpack.');
    if (/\.(wad|deh|bex)$/i.test(base)) files.push({ name: base, bytes: await unzipEntry(bytes, e) });
    else if (/\.txt$/i.test(base) && texts.length < maxTexts && e.size < 200000) {
      try { texts.push({ name: e.name, text: dec.decode(await unzipEntry(bytes, e)) }); } catch { /* skip */ }
    }
  }
  return { files, texts };
}
