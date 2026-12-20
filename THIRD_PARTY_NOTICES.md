# Third-party notices

License-level notices for everything this repository includes or derives from.
Human-readable credits (who made what, and what is still unclear) are in
[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md). Provenance and the list of local
changes to vendored code are in [UPSTREAM.md](UPSTREAM.md).

The project itself is **AGPL-3.0-only**. See [LICENSE](LICENSE) for the full text.
Vendored components keep their own licenses; nothing below is relicensed.

## Vendored code

### google-surf-mcp 1.1.8

- Location: `third_party/search-engine/`
- Upstream: https://github.com/HarimxChoi/google-surf-mcp
- Copyright: harimxchoi
- License: MIT, full text at `third_party/search-engine/LICENSE`
- Status: **modified** in place. Every change is listed in [UPSTREAM.md](UPSTREAM.md);
  the upstream build is patched as text, so the vendored tree is what actually runs.

### Transformers.js runtime (vendored by upstream, not by us)

- Location: `third_party/search-engine/vendor/transformers.node.min.mjs`
- Upstream: https://github.com/huggingface/transformers.js
- License: Apache-2.0, full text at
  `third_party/search-engine/vendor/TRANSFORMERS_LICENSE`
- Status: patched by upstream itself (pinned tokenizer discovery for offline
  revision caches). Both SHA-256 fingerprints and the patch notes are in
  `third_party/search-engine/vendor/PATCHES.md`.

### puppeteer-extra-plugin-stealth 2.11.2

- Location: `third_party/search-engine/vendor/puppeteer-extra-plugin-stealth/`
- Upstream: https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-stealth
- Copyright: berstend and contributors
- License: MIT, full text at
  `third_party/search-engine/vendor/puppeteer-extra-plugin-stealth/LICENSE`
- Status: **unchanged**. Runtime `index.js`, `index.d.ts`, all evasions, manifest
  and license are copied from npm release 2.11.2. The host registers the packaged evasions
  and their nested launch plugins explicitly. See
  `third_party/search-engine/vendor/PATCHES.md`.

### puppeteer-extra-plugin-user-preferences 2.4.1

- Location: `third_party/search-engine/vendor/puppeteer-extra-plugin-user-preferences/`
- Upstream: https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-user-preferences
- Copyright: berstend and contributors
- License: MIT, full text at
  `third_party/search-engine/vendor/puppeteer-extra-plugin-user-preferences/LICENSE`
- Status: **unchanged**. `index.js`, manifest and license are copied from npm
  release 2.4.1. It supplies preferences data to `user-data-dir`; its
  `deepmerge@4.3.1` runtime dependency is pinned directly in both manifests.

### puppeteer-extra-plugin-user-data-dir 2.4.1

- Location: `third_party/search-engine/vendor/puppeteer-extra-plugin-user-data-dir/`
- Upstream: https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-user-data-dir
- Copyright: berstend and contributors
- License: MIT, full text at
  `third_party/search-engine/vendor/puppeteer-extra-plugin-user-data-dir/LICENSE`
- Status: **modified**. Version stays 2.4.1. `index.js` keeps its plugin API but
  writes the preference file and deletes temporary profiles with Node's built-in
  `fs`; the upstream `fs-extra` and `rimraf 3` dependencies are removed from
  the vendored manifest. Exact changes are in
  `third_party/search-engine/vendor/PATCHES.md`.

## Bundled model

### reCAPTCHA tile classifier

- Location: `third_party/search-engine/build/models/recaptcha_classifier.onnx`
- Size: 20,402,226 bytes
- Upstream project: https://github.com/cateyelow/recaptcha_ia_solver (MIT)
- Model: fine-tuned `yolov8s-cls`, 14 classes, input `[1,3,128,128]`, ONNX export
- Training data: merged verytuffcat `recaptcha-dataset` and DannyLuna
  `recaptcha-57k-images-dataset` (~57k images), see
  [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) for the caveats
- Runtime: `onnxruntime-node`, CPU only, no network calls
- License of the export: **AGPL-3.0**. The exporter's repository is MIT, but the
  model was produced with the AGPL-3.0 Ultralytics YOLO toolkit, and Ultralytics
  treats trained YOLO models as AGPL-3.0 by default. This repository therefore
  ships under AGPL-3.0-only rather than asserting MIT on the weights.

The classifier is the free offline tier of the CAPTCHA handling. It is a
classifier of image tiles, not a language model.

## Not vendored

- **npm dependencies.** Restored by `npm run install-deps` from
  `third_party/search-engine/package-lock.json` (445 pinned entries). Each package
  carries its own license in its own directory after install.
- **Ultralytics YOLO.** AGPL-3.0 toolkit that trained the classifier. Ultralytics
  treats trained models as AGPL-3.0 by default, which is why this project is
  licensed AGPL-3.0-only; only the trained export ships here.
- **Open Images V7 / `yolov8x-oiv7`.** Upstream's fallback detector for challenge
  classes outside the 14; we do not bundle it.
- **HarimxChoi's upstream docs and assets.** `assets/`, `guides/` and `examples/`
  inside the vendored tree are upstream material under the upstream MIT license.

## Google

This server reads Google's public search pages and the pages those results link
to. It does not redistribute Google's index: what a client sees is what the page
itself displayed at read time. Search results and snippets belong to Google and
to the sites they come from.

Google and reCAPTCHA are trademarks of Google LLC. This project is not
affiliated with, sponsored by, or endorsed by Google.
