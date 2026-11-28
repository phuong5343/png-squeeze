// Row filtering for Squeeze. Every candidate form's samples are filtered
// several ways — each row one fixed filter, or each row chosen by a
// heuristic — and the screen keeps whichever filtered stream zlib likes
// best, so the heuristics only need to nominate good candidates.

export type FilterChoice = 0 | 1 | 2 | 3 | 4 | "minsum" | "pairs" | "entropy";

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Write row `cur` filtered by `type` into `out` (no filter byte). */
export function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) { out.set(cur); return; }
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let pred: number;
    if (type === 1) pred = a;
    else if (type === 2) pred = b;
    else if (type === 3) pred = (a + b) >> 1;
    else pred = paeth(a, b, c);
    out[i] = (cur[i] - pred) & 0xff;
  }
}

/** The PNG spec's minimum-sum-of-absolute-signed-differences cost. */
function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}

/** Zero-order entropy of the row in bits: a direct estimate of coded size. */
function entropyBits(row: Uint8Array, hist: Uint32Array): number {
  hist.fill(0);
  for (let i = 0; i < row.length; i++) hist[row[i]]++;
  const n = row.length;
  let bits = 0;
  for (let v = 0; v < 256; v++) {
    const c = hist[v];
    if (c) bits += c * Math.log2(n / c);
  }
  return bits;
}

/** Distinct adjacent byte pairs: rows whose bytes repeat in runs score low. */
function pairCount(row: Uint8Array, seen: Uint32Array, stamp: number): number {
  let distinct = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) { seen[pair] = stamp; distinct++; }
  }
  return distinct;
}

/**
 * Filter all rows of `samples` (height rows of width*bpp) by `choice` into a
 * fresh buffer of height*(stride+1) bytes, each row behind its filter byte.
 */
export function filteredData(samples: Uint8Array, width: number, height: number, bpp: number, choice: FilterChoice): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  if (typeof choice === "number") {
    for (let y = 0; y < height; y++) {
      const at = y * (stride + 1);
      raw[at] = choice;
      filterRow(choice, samples.subarray(y * stride, (y + 1) * stride), y === 0 ? null : samples.subarray((y - 1) * stride, y * stride), bpp, raw.subarray(at + 1, at + 1 + stride));
    }
    return raw;
  }
  const trials: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) trials.push(new Uint8Array(stride));
  const hist = new Uint32Array(256);
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let bestType = 0, bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trials[t]);
      let cost: number;
      if (choice === "minsum") cost = signedSum(trials[t]);
      else if (choice === "pairs") cost = pairCount(trials[t], seen, ++stamp);
      else cost = entropyBits(trials[t], hist);
      if (cost < bestCost) { bestCost = cost; bestType = t; }
    }
    const at = y * (stride + 1);
    raw[at] = bestType;
    raw.set(trials[bestType], at + 1);
  }
  return raw;
}
