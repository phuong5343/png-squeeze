// PNG plumbing for Squeeze: a decoder that turns any contest-legal PNG
// (bit depth 8, colour types 0/2/3/4/6, non-interlaced) into raw RGBA, and
// an encoder that assembles a PNG from chunks with correct CRCs.
// Written for this entry; the only library call is zlib inflate for IDAT.
import { inflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, crc = 0xffffffff): number {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff;
  view.setUint32(8 + data.length, crc >>> 0);
  return out;
}

export interface PngFormHead {
  colourType: number;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
}

/** Assemble a complete PNG: signature, IHDR, PLTE?, tRNS?, one IDAT, IEND. */
export function buildPng(width: number, height: number, head: PngFormHead, idat: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = head.colourType;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
  ];
  if (head.plte) parts.push(chunk("PLTE", head.plte));
  if (head.trns) parts.push(chunk("tRNS", head.trns));
  parts.push(chunk("IDAT", idat));
  parts.push(chunk("IEND", new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode a PNG of bit depth 8 into RGBA bytes. Throws on anything else. */
export function decodePng(bytes: Uint8Array): DecodedImage {
  if (bytes.length < 8 || bytes[0] !== 137 || bytes[1] !== 80) throw new Error("not a PNG");
  let width = 0, height = 0, colourType = -1, bitDepth = 0, interlace = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      const v = new DataView(bytes.buffer, bytes.byteOffset + at + 8);
      width = v.getUint32(0); height = v.getUint32(4);
      bitDepth = data[8]; colourType = data[9]; interlace = data[12];
    } else if (type === "PLTE") plte = new Uint8Array(data);
    else if (type === "tRNS") trns = new Uint8Array(data);
    else if (type === "IDAT") idatParts.push(new Uint8Array(data));
    else if (type === "IEND") break;
    at += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error("unsupported PNG: bit depth " + bitDepth + ", interlace " + interlace);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colourType as 0 | 2 | 3 | 4 | 6];
  if (channels === undefined) throw new Error("unsupported colour type " + colourType);
  const idatLen = idatParts.reduce((s, p) => s + p.length, 0);
  const idat = new Uint8Array(idatLen);
  { let o = 0; for (const p of idatParts) { idat.set(p, o); o += p.length; } }
  const raw = new Uint8Array(inflateSync(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error("short IDAT stream");
  // Unfilter into samples.
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowAt = y * (stride + 1), outAt = y * stride, prevAt = (y - 1) * stride;
    const ft = raw[rowAt];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowAt + 1 + i];
      const a = i >= channels ? samples[outAt + i - channels] : 0;
      const b = y > 0 ? samples[prevAt + i] : 0;
      const c = y > 0 && i >= channels ? samples[prevAt + i - channels] : 0;
      let v: number;
      if (ft === 0) v = x;
      else if (ft === 1) v = x + a;
      else if (ft === 2) v = x + b;
      else if (ft === 3) v = x + ((a + b) >> 1);
      else if (ft === 4) v = x + paeth(a, b, c);
      else throw new Error("bad filter type " + ft);
      samples[outAt + i] = v & 0xff;
    }
  }
  // Expand samples to RGBA.
  const rgba = new Uint8Array(width * height * 4);
  const n = width * height;
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns && trns.length >= 6
      ? [trns[1], trns[3], trns[5]] : null;
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = key && samples[s] === key[0] && samples[s + 1] === key[1] && samples[s + 2] === key[2] ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns && trns.length >= 2 ? trns[1] : -1;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      const g = samples[s];
      rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = samples[s + 1];
    }
  } else { // colour type 3
    if (!plte) throw new Error("palette PNG without PLTE");
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const idx = samples[i];
      rgba[d] = plte[idx * 3]; rgba[d + 1] = plte[idx * 3 + 1]; rgba[d + 2] = plte[idx * 3 + 2];
      rgba[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}
