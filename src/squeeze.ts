// Squeeze one image: screen every candidate form and filter choice with a
// fast zlib pass, then give the finalists a full-strength pass and keep
// the smallest complete PNG. Every step is a pure function of the pixels,
// so two runs write the same bytes.
import { constants, deflateSync } from "node:zlib";
import { filteredData } from "./filter.ts";
import { formsOf, type Form } from "./forms.ts";
import { buildPng } from "./png.ts";

const SCREEN_OPTS = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY } as const;
const FINAL_OPTS = { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY } as const;
const FINAL_FILTERED_OPTS = { level: 9, memLevel: 9, strategy: constants.Z_FILTERED } as const;

/** Bytes a form's PLTE and tRNS chunks add around the IDAT stream. */
function chunkBytes(form: Form): number {
  return (form.plte ? 12 + form.plte.length : 0) + (form.trns ? 12 + form.trns.length : 0);
}

interface Candidate {
  form: Form;
  data: Uint8Array;
  stream: Uint8Array;
  total: number;
}

export function squeezePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const forms = formsOf(rgba);
  const screened: Candidate[] = [];
  for (const form of forms) {
    const extra = chunkBytes(form);
    for (const choice of form.choices) {
      const data = filteredData(form.samples, width, height, form.bpp, choice);
      const stream = new Uint8Array(deflateSync(data, SCREEN_OPTS));
      screened.push({ form, data, stream, total: stream.length + extra });
    }
  }
  screened.sort((a, b) => a.total - b.total);
  // Finalists: the best two screened candidates get full-strength deflate,
  // in both the default and the filtered strategy; the screen stream of the
  // best candidate also competes, so the result never exceeds the screen.
  let best: Candidate = screened[0];
  const finalists = screened.slice(0, 2);
  for (const cand of finalists) {
    for (const opts of [FINAL_OPTS, FINAL_FILTERED_OPTS]) {
      const stream = new Uint8Array(deflateSync(cand.data, opts));
      const total = stream.length + chunkBytes(cand.form);
      if (total < best.total) best = { form: cand.form, data: cand.data, stream, total };
    }
  }
  return buildPng(width, height, best.form, best.stream);
}
