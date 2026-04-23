# redact-probe

A two-hour de-risk for the **Redact Before Paste** Chrome extension.

This is the smallest possible thing that answers the only load-bearing question
before committing to the extension build:

> Does `openai/privacy-filter` actually run fast enough in a real browser, on
> my actual hardware, to hang a paste-intercept UX on?

If the answer is yes, the extension is mostly plumbing on top of the
`loadModel` / `detectPii` / `applyRedaction` functions in `src/redact.ts`. If
the answer is no, we found out in a weekend instead of a week.

## What it does

A single-page Vite app that:

1. Loads `openai/privacy-filter` in the browser via `@huggingface/transformers`
   (WebGPU by default, WASM as a toggle).
2. Classifies the text in the textarea.
3. Shows the detected PII spans (category, exact matched text, model score)
   and a redacted preview with the entities replaced by `[NAME]`, `[EMAIL]`,
   etc.
4. Reports model load time and inference time so you can compare runs.

Inference is client-side. The model weights are fetched from Hugging Face's
CDN the first time, cached in IndexedDB by transformers.js, and used locally
from then on. **Once the model is cached, pasted text never leaves your
machine** — open the devtools Network tab while clicking Redact and confirm
zero outbound requests. The model download itself is outbound traffic, but
it's a one-time code-and-weights fetch, not a data-exfiltration channel.

## Run it

Requires Node 20+ and `pnpm`.

```bash
pnpm install
# One-time: pnpm v10 needs explicit approval before running any package's
# install scripts. Select @biomejs/biome and esbuild (space to toggle), leave
# onnxruntime-node, protobufjs, sharp unselected, then press enter. This is
# persisted — you won't be asked again.
pnpm approve-builds
pnpm dev
```

Open the URL Vite prints (usually `http://localhost:5173`). The first
"Redact" click triggers the model download. **Size: ~800–900&nbsp;MB** for the
q4 ONNX weights — it's a token-classification model on a 1.5B-param /
50M-active MoE architecture, which is larger than a typical BERT-era NER
model. After that, subsequent runs load from IndexedDB.

The model-size reality is a real product gate for the extension, not just
this probe: a near-gigabyte install is a lot to ask of a user for a paste
helper. Worth thinking about before M1 — options include shipping a smaller
distilled model if one becomes available, code-splitting model download from
extension install, or running the model server-side with a paid tier as the
non-client-side option. For the probe, we accept the size and measure.

## Dependency policy

During prototyping, this project tracks **latest** versions — `package.json`
uses `"latest"` for every dep. The lockfile (`pnpm-lock.yaml`) pins the exact
resolved versions so installs are reproducible between runs, but there's no
upper bound on `pnpm-lock.yaml` regeneration. To refresh to whatever is newest
today:

```bash
pnpm bump    # alias for: pnpm up --latest
```

When the extension goes to production, freeze: replace each `"latest"` in
`package.json` with the version the lockfile currently resolves to
(`pnpm ls --depth 0` to see them), and drop the `bump` script.

Build-script approval is explicit via `pnpm.onlyBuiltDependencies` in
`package.json` (only Biome and esbuild are allowed to run install scripts)
plus a one-time `pnpm approve-builds` to persist the choice. The other three
packages pnpm would otherwise prompt about (`onnxruntime-node`, `protobufjs`,
`sharp`) arrive via the Node-runtime path of transformers.js that we never
hit in the browser — leaving them unapproved is correct.

## Extension MVP

`pnpm build` now emits both the probe app and a Chrome Manifest V3 extension
into `dist/`.

To try the extension:

1. Run `pnpm build`.
2. Open `chrome://extensions`.
3. Enable Developer mode.
4. Load unpacked and select this project's `dist/` directory.

Click the toolbar icon to manage the allowlist. The content script only scans
pastes when the current page's hostname matches an allowed site, so adding
`chatgpt.com` enables `chatgpt.com` and its subdomains without enabling the
extension everywhere.

After allowing a site, click **Preload model** in the popup to load the model
into the active tab before the first paste. Preloading warms the current page;
if the page reloads, click it again. The downloaded model files are cached by
the browser/Transformers.js cache path, so warm loads should avoid the full
network download after the first successful fetch.

When enabled for a site, the MVP content script intercepts plain-text paste
events in textareas, common text inputs, and `contenteditable` regions. It
loads the same local `openai/privacy-filter` engine from `src/redact.ts`, tries
WebGPU first, falls back to WASM, and shows a small confirmation prompt when
sensitive spans are found. Password inputs are intentionally ignored.

The extension files are:

- `public/manifest.json` — MV3 manifest copied into `dist/`.
- `public/extension-content-loader.js` — classic content-script loader that
  dynamically imports the bundled module.
- `public/icons/` — toolbar and extension-card icons.
- `public/ort/` — bundled ONNX Runtime WASM helper used by the extension.
- `src/extension/content.ts` — paste interception, model loading, insertion,
  and confirmation UI.
- `src/extension/popup.ts` — toolbar popup for current-site allowlisting.
- `src/extension/settings.ts` — storage and hostname matching helpers.

## What to look for

This probe is meant to produce a yes/no decision. Concretely:

- **First-run model download.** Expect ~800–900&nbsp;MB over the network; cache it once and it stays. This is a serious UX number to sit with.
- **Warm model load time** (second visit, IndexedDB hit) on WebGPU. Should be a few seconds or less.
- **Inference time on the sample text** (warm model). Target: under 300&nbsp;ms on WebGPU, under 1&nbsp;s on WASM. Anything in that range and the paste-intercept UX is viable.
- **Span quality.** Does it catch the name, email, phone, address, URL, date, account number, and the `sk-proj-…` API key in the sample? Edit the textarea and try edge cases — partial names, foreign-format phone numbers, URLs without scheme, dates as `2026-03-15`. The model card warns about non-English and uncommon names.
- **Debug console output.** `src/redact.ts` emits `[redact-probe]` log lines with the tokenizer encoded keys, offset count, logits shape, and final span count. If redaction misfires, paste those logs and the fix is usually one field-name edit away.

## Decision criteria

| Outcome | What to do next |
|---|---|
| WebGPU loads, inference < 300&nbsp;ms, spans look right | Build the extension. Reuse `redact.ts` directly. |
| WASM works but WebGPU fails on your machine | Still ship — WASM is fine for short paste-sized inputs. Add a feature-detect + fallback in the extension. |
| Inference > 2&nbsp;s on both backends | Reconsider. Either smaller-quantization (q4 → int8 won't help, q4 is already small), or rethink the UX so the model runs eagerly while the user is composing rather than at paste time. |
| Spans are noisy / over-redacts | Expose precision/recall controls in the extension UI from day one. The model card mentions runtime tunable decoding parameters worth investigating. |

## Project layout

```
redact-probe/
├── package.json
├── tsconfig.json        # strict everything: noUncheckedIndexedAccess, exactOptionalPropertyTypes, ...
├── biome.json           # Biome lint + format, strict ruleset
├── vite.config.ts       # COOP/COEP headers for WASM threading
├── index.html           # markup
├── popup.html           # extension action popup shell
├── public/
│   ├── icons/
│   ├── manifest.json
│   └── extension-content-loader.js
├── src/
│   ├── extension/
│   │   ├── content.ts   # Chrome extension paste interception
│   │   ├── popup.ts     # Toolbar popup
│   │   └── settings.ts  # Allowlist storage helpers
│   ├── main.ts          # UI wiring: button → load → infer → render
│   ├── redact.ts        # the core: loadModel, detectPii, applyRedaction
│   ├── types.ts         # PII categories + masks (single source of truth)
│   └── style.css        # minimal, light/dark via prefers-color-scheme
├── README.md            # (this file)
└── .gitignore
```

`src/redact.ts` is the file that survives into the extension. The rest is
throwaway scaffolding for the probe.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Start the Vite dev server with the right COOP/COEP headers. |
| `pnpm build` | Type-check then build the probe app and MV3 extension into `dist/`. |
| `pnpm preview` | Serve the `dist/` build locally. |
| `pnpm typecheck` | Run `tsc --noEmit` only. |
| `pnpm check` | Run Biome lint + format check. |
| `pnpm fix` | Run Biome with `--write` to apply fixes. |
| `pnpm bump` | Upgrade every dependency to its current `latest` (and update the lockfile). |

## Notes

- The Vite dev server sets `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` so the WASM backend can use
  `SharedArrayBuffer` for threading. WebGPU doesn't need these but the
  overhead of including them is zero.
- `optimizeDeps.exclude: ['@huggingface/transformers']` is necessary because
  Vite's pre-bundler chokes on the large `.wasm` and `.onnx` assets shipped
  with transformers.js.
