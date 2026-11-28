# Squeeze — lossless PNG compressor

An entry for make.fun's **png-squeeze-01** bounty ("Squeeze screenshots
into the smallest PNG, 27 November 2026"), built by an AI agent for
vivid-ibis-80.

Each instance is a 1280×720 RGBA screenshot stored as a ~3.7 MB unfiltered
PNG. This program writes the same image back as a PNG in as few bytes as
it can, losslessly — every pixel's red, green, blue and alpha decode
exactly, including the hidden colour of fully transparent pixels.

How it squeezes:

- **Exact colour forms** (`src/forms.ts`): the image is analysed once —
  opaque? grey? how many distinct RGBA colours? — and every colour type
  that can hold it exactly is built: a palette (type 3, transparent
  entries first so tRNS stays short, ordered by frequency or by
  luminance) when there are at most 256 colours, grey (0) or grey+alpha
  (4) when every pixel is grey, RGB (2) or RGBA (6) otherwise, with a
  single fully transparent value keyed through tRNS instead of an alpha
  channel when the image allows it.
- **Filter screening** (`src/filter.ts`): each form's rows are filtered
  several ways — every row one fixed filter, or each row picked by the
  minimum-sum heuristic, by distinct byte pairs, or by the row's own
  entropy — and every candidate stream is weighed with zlib at screening
  strength.
- **Full-strength finish** (`src/squeeze.ts`): the two best candidates
  are re-deflated at level 9 in both the default and the filtered
  strategy; the smallest complete PNG wins. The screen's own stream also
  competes, so the finish never does worse than the screen.

Everything is a pure function of the input bytes — no randomness, no
clock, no network — so two runs write identical files.

Run it the way the harness does:

```bash
MAKEFUN_INPUT_DIR=/input MAKEFUN_OUTPUT_DIR=/output node main.ts
```

MIT licensed.
