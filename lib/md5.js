/**
 * MD5 (RFC 1321) for Bilibili WBI request signing.
 *
 * This is not used for security, password storage or authentication. Bilibili's
 * public WBI scheme uses MD5 as a request checksum. Implemented from the RFC
 * algorithm; no third-party code.
 */

const SHIFT = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const TABLE = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32) >>> 0,
);

export function md5(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  const bitLength = bytes.length * 8;
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;

  // 64-bit little-endian bit length. JS numbers are safe for practical inputs.
  const lengthLow = bitLength >>> 0;
  const lengthHigh = Math.floor(bitLength / 0x100000000) >>> 0;
  for (let i = 0; i < 4; i += 1) {
    buffer[paddedLength - 8 + i] = (lengthLow >>> (i * 8)) & 0xff;
    buffer[paddedLength - 4 + i] = (lengthHigh >>> (i * 8)) & 0xff;
  }

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;

  for (let offset = 0; offset < buffer.length; offset += 64) {
    const words = new Uint32Array(16);
    for (let i = 0; i < 16; i += 1) {
      const base = offset + i * 4;
      words[i] =
        (buffer[base] |
          (buffer[base + 1] << 8) |
          (buffer[base + 2] << 16) |
          (buffer[base + 3] << 24)) >>>
        0;
    }

    let aa = a;
    let bb = b;
    let cc = c;
    let dd = d;

    for (let i = 0; i < 64; i += 1) {
      let f;
      let g;
      if (i < 16) {
        f = (bb & cc) | (~bb & dd);
        g = i;
      } else if (i < 32) {
        f = (dd & bb) | (~dd & cc);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = bb ^ cc ^ dd;
        g = (3 * i + 5) % 16;
      } else {
        f = cc ^ (bb | ~dd);
        g = (7 * i) % 16;
      }

      const sum = (aa + f + TABLE[i] + words[g]) >>> 0;
      const rotated = ((sum << SHIFT[i]) | (sum >>> (32 - SHIFT[i]))) >>> 0;
      const next = (bb + rotated) >>> 0;
      aa = dd;
      dd = cc;
      cc = bb;
      bb = next;
    }

    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
  }

  return [a, b, c, d].map(littleEndianHex).join('');
}

function littleEndianHex(value) {
  let output = '';
  for (let i = 0; i < 4; i += 1) {
    output += ((value >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
  }
  return output;
}
