# Third-party notices

This project is not a fork. It is a new project whose `third_party/` directory
contains vendored third-party source that we build on. Everything below keeps
its original license; nothing is relicensed.

## google-surf-mcp 1.1.8

- Location: `third_party/google-surf-mcp/`
- Upstream: https://github.com/HarimxChoi/google-surf-mcp
- Author: harimxchoi
- License: MIT, full text kept at `third_party/google-surf-mcp/LICENSE`
- Status: **modified** — see [UPSTREAM.md](UPSTREAM.md) for the exact list of
  local changes. Upstream files were patched in place; the vendored tree is what
  runs, so it is also the source of truth for the code this project ships.

The upstream npm package also ships prebuilt `build/` output. We vendor that
output as delivered by the published `1.1.8` tarball and patch it in place, so a
clean checkout needs no TypeScript toolchain.

## Transformers.js runtime (vendored by upstream)

- Location: `third_party/google-surf-mcp/vendor/transformers.node.min.mjs`
- Upstream: https://github.com/huggingface/transformers.js
- License: Apache-2.0, full text at
  `third_party/google-surf-mcp/vendor/TRANSFORMERS_LICENSE`
- Status: patched by upstream itself, not by us; the six-replacement patch
  (pinned tokenizer discovery for offline revision caches) and both SHA-256
  fingerprints are documented in `third_party/google-surf-mcp/vendor/PATCHES.md`.

## reCAPTCHA image classifier

- Location: `third_party/google-surf-mcp/build/models/recaptcha_classifier.onnx`
- Model: `cateyelow/recaptcha_ia_solver` (https://huggingface.co/cateyelow/recaptcha_ia_solver)
- License: MIT (per the model card)
- Size: 20,402,226 bytes (yolov8s-cls image classifier)
- What it does here: the free offline tier of the CAPTCHA solver. It classifies
  the 3x3 image grid of a reCAPTCHA challenge into tile classes; it is not a
  language model, makes no network calls, and runs on CPU through
  `onnxruntime-node`. The classifier preprocessing needs `sharp`; if `sharp` is
  missing the model is skipped and image challenges fall through to the next
  tier instead of hanging.

## npm dependencies

Not vendored. `third_party/google-surf-mcp/package-lock.json` pins the exact
dependency tree (357 packages) and `npm ci --ignore-scripts` restores it. Each
package carries its own license in its own directory after install.

## Assets

`third_party/google-surf-mcp/assets/` and `guides/`, `examples/` are upstream
documentation images and samples, kept under the upstream MIT license.
