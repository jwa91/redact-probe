# Redact Before Paste

Redact Before Paste is a Chrome extension that checks pasted plain text for
sensitive information before it is inserted into a page. It only scans paste
events on websites you explicitly add to the allowlist.

The point of the extension is that redaction runs in your browser before the
pasted text is inserted into the page, so sensitive text can be removed before
the destination website receives it. It uses the bundled
`@huggingface/transformers` runtime to run
[`openai/privacy-filter`](https://huggingface.co/openai/privacy-filter) locally
with WebGPU when available, falling back to WASM when needed.

When sensitive spans are found, it shows a local confirmation prompt with three
choices:

- `Redact`: insert the redacted text.
- `Paste original`: insert the original pasted text.
- `Cancel`: do not insert anything.

## Status

This is an unpacked Chrome extension, not a Chrome Web Store package. It has
been tested as a local extension in Chromium-family browsers such as Chrome and
Helium.

## Privacy Model

- Pasted text is checked locally in your browser.
- Paste scanning is disabled until you allow a website from the extension
  popup.
- The extension ignores password inputs.
- The first model load downloads model files from Hugging Face. That download is
  for the model/runtime assets, not for your pasted text. After that, browser
  caching should avoid the full download on warm loads.
- The extension code does not send pasted text to a server.

The initial model download is large, roughly 800-900 MB for the quantized model
weights used by `@huggingface/transformers`.

## Install From Source

Requirements:

- Node.js 20 or newer
- pnpm 10
- Chrome, Helium, or another Chromium-family browser with Manifest V3 support

Build the extension:

```bash
pnpm install
pnpm build
```

Load it in the browser:

1. Open `chrome://extensions`.
2. Enable `Developer mode`.
3. Click `Load unpacked`.
4. Select this repository's `dist/` directory.
5. Pin the extension from the browser toolbar if you want quick access.

## Use

1. Open a website where you want paste scanning.
2. Click the Redact Before Paste toolbar icon.
3. Click `Allow this site`, or add a hostname such as `chatgpt.com`.
4. Optionally click `Preload model` to warm up the current tab before the first
   paste.
5. Paste plain text into a textarea, text input, or `contenteditable` field.

Allowing `example.com` also allows its subdomains, such as
`chat.example.com`.

## Development

```bash
pnpm dev        # Start the Vite dev server for local UI work
pnpm typecheck  # Run TypeScript without emitting files
pnpm check      # Run Biome lint and format checks
pnpm fix        # Apply Biome fixes
pnpm build      # Build the unpacked extension into dist/
```

The build outputs the Manifest V3 extension into `dist/`. That directory is
generated and intentionally ignored by Git.

## Project Layout

```text
.
├── public/
│   ├── extension-content-loader.js
│   ├── icons/
│   ├── manifest.json
│   └── ort/
├── src/
│   ├── extension/
│   │   ├── content.ts
│   │   ├── messages.ts
│   │   ├── popup.ts
│   │   └── settings.ts
│   ├── redact.ts
│   └── types.ts
├── popup.html
├── vite.config.ts
└── package.json
```

## Limitations

- Detection quality depends on the `openai/privacy-filter` model and may miss
  sensitive text or redact too much.
- Only plain text paste events are scanned.
- The content script is installed broadly so it can catch paste events, but it
  returns immediately on hosts that are not in your allowlist.
- This is not a compliance product and should not be treated as a guarantee
  that all sensitive information has been removed.
