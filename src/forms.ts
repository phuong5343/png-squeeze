// Candidate encodings for one image. A form is any colour type that holds
// the image's RGBA bytes exactly: a palette when there are at most 256
// distinct RGBA colours (hidden colour under transparent pixels counts —
// the palette is keyed on all four channels), grey forms when every pixel
// has r = g = b, and a tRNS colour key instead of an alpha channel when a
// single fully transparent value is the only transparency in the image.
import type { FilterChoice } from "./filter.ts";

export interface Form {
  colourType: number;
  bpp: number;
  samples: Uint8Array;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
  choices: FilterChoice[];
}

interface ColourInfo {
  word: number;
  r: number; g: number; b: number; a: number;
  count: number;
}

export interface Analysis {
  opaque: boolean;
  grey: boolean;
  colours: ColourInfo[] | null; // null when more than 256 distinct colours
}

export function analyse(rgba: Uint8Array): Analysis {
  const n = rgba.length >>> 2;
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true, grey = true;
  const counts = new Map<number, number>();
  const firstSeen = new Map<number, number>(); // word -> byte offset of first pixel
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = words[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else { counts.set(c, 1); firstSeen.set(c, d); }
      } else counts.set(c, k + 1);
    }
  }
  let colours: ColourInfo[] | null = null;
  if (!many) {
    // Channels are read from the byte view at each colour's first pixel,
    // never decoded from the word's numeric value, so the platform's byte
    // order cannot scramble them.
    colours = [...counts.entries()].map(([word, count]) => {
      const d = firstSeen.get(word)!;
      return { word, count, r: rgba[d], g: rgba[d + 1], b: rgba[d + 2], a: rgba[d + 3] };
    });
  }
  return { opaque, grey, colours };
}

/**
 * The single fully transparent value usable as a tRNS key, or null: every
 * non-opaque pixel must be exactly this value at alpha 0, and no opaque
 * pixel may share it. Returned packed as (r<<16)|(g<<8)|b, or the grey
 * level when `grey` is set.
 */
export function transparentKey(rgba: Uint8Array, grey: boolean): number | null {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

/** Samples of the image in a channel colour type (0, 2, 4 or 6). */
export function samplesOf(rgba: Uint8Array, colourType: number): Uint8Array {
  if (colourType === 6) return rgba;
  const n = rgba.length >>> 2;
  const ch = colourType === 0 ? 1 : colourType === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    out[s] = rgba[d];
    if (colourType === 4) out[s + 1] = rgba[d + 3];
    else if (colourType === 2) { out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

function paletteForm(rgba: Uint8Array, colours: ColourInfo[], order: "count" | "luminance"): Form {
  const lum = (c: ColourInfo) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    // Transparent entries first (by alpha) so the tRNS chunk stays short.
    const tx = x.a === 255 ? 1 : 0, ty = y.a === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (tx === 0 && x.a !== y.a) return x.a - y.a;
    if (order === "luminance") return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const slot = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = slot.get(words[i])!;
  return { colourType: 3, bpp: 1, samples: indices, plte, trns, choices: [0, "minsum", "entropy", "pairs"] };
}

/** Every form worth screening for this image. */
export function formsOf(rgba: Uint8Array): Form[] {
  const { opaque, grey, colours } = analyse(rgba);
  const forms: Form[] = [];
  if (colours !== null) {
    forms.push(paletteForm(rgba, colours, "count"));
    forms.push(paletteForm(rgba, colours, "luminance"));
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let colourType: number;
  let trns: Uint8Array | null = null;
  if (grey) {
    colourType = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    colourType = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[colourType as 0 | 2 | 4 | 6]!;
  forms.push({
    colourType, bpp, samples: samplesOf(rgba, colourType), plte: null, trns,
    choices: [0, 1, 2, 4, "minsum", "pairs", "entropy"],
  });
  return forms;
}
