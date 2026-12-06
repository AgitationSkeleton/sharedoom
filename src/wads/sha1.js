// SHA-1 (WADs are named by it) and MD5 (the classic IWAD lists) of a file.
// SHA-1 uses WebCrypto where the page may (secure contexts: https, localhost,
// app://, the Android app), else a small JavaScript version.

const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

export async function sha1(bytes) {
  if (globalThis.crypto?.subtle) {
    try { return hex(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))); } catch { /* fall through */ }
  }
  return sha1js(bytes);
}

function sha1js(m) {
  const len = m.length, words = ((len + 8) >> 6) + 1, w = new Uint32Array(words * 16);
  for (let i = 0; i < len; i++) w[i >> 2] |= m[i] << (24 - (i & 3) * 8);
  w[len >> 2] |= 0x80 << (24 - (len & 3) * 8);
  w[words * 16 - 1] = len * 8;
  w[words * 16 - 2] = Math.floor(len / 0x20000000);
  let [a0, b0, c0, d0, e0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const x = new Uint32Array(80);
  for (let o = 0; o < w.length; o += 16) {
    for (let t = 0; t < 80; t++) {
      x[t] = t < 16 ? w[o + t] : ((v) => (v << 1) | (v >>> 31))(x[t - 3] ^ x[t - 8] ^ x[t - 14] ^ x[t - 16]);
    }
    let a = a0, b = b0, c = c0, d = d0, e = e0;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (((a << 5) | (a >>> 27)) + f + e + k + x[t]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0; e0 = (e0 + e) >>> 0;
  }
  return [a0, b0, c0, d0, e0].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

// MD5 (RFC 1321): WebCrypto has none, and the classic IWAD lists are MD5.
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(m) {
  const len = m.length, words = ((len + 8) >> 6) + 1, w = new Uint32Array(words * 16);
  for (let i = 0; i < len; i++) w[i >> 2] |= m[i] << ((i & 3) * 8);
  w[len >> 2] |= 0x80 << ((len & 3) * 8);
  w[words * 16 - 2] = (len * 8) >>> 0;
  w[words * 16 - 1] = Math.floor(len / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < w.length; o += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = S[(i >> 4) * 4 + (i & 3)];
      const t = d; d = c; c = b;
      const sum = (a + f + K[i] + w[o + g]) >>> 0;
      b = (b + ((sum << s) | (sum >>> (32 - s)))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((v) => hex(new Uint8Array(new Uint32Array([v]).buffer))).join('');
}
