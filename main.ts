// Squeeze — a lossless PNG compressor for make.fun's png-squeeze-01 bounty
// ("Squeeze screenshots into the smallest PNG, 27 November 2026").
//
// For every instance directory in $MAKEFUN_INPUT_DIR (each holding one
// image.png, a 1280x720 RGBA screenshot stored uncompressed), write the
// same image to $MAKEFUN_OUTPUT_DIR/<id>/image.png in as few bytes as
// possible: an exact colour-type reduction (palette, grey, or a tRNS key),
// per-row filter choices screened by zlib, and a full-strength final
// deflate. Pure computation on the input bytes: two runs agree byte for
// byte, and nothing is read but the instances themselves.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "./src/png.ts";
import { squeezePng } from "./src/squeeze.ts";

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

// Only directories are instances; anything else in the input listing is
// not ours to answer. Sorted order keeps the run reproducible.
const ids = readdirSync(inputDir)
  .filter((id) => statSync(join(inputDir, id)).isDirectory())
  .sort();
for (const id of ids) {
  const bytes = new Uint8Array(readFileSync(join(inputDir, id, "image.png")));
  const image = decodePng(bytes);
  const out = squeezePng(image.width, image.height, image.rgba);
  const dir = join(outputDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "image.png"), out, { mode: 0o644 });
}
