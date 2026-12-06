# Acknowledgements

The project exists because of other people's work. This file credits everything
the project builds on, splits code from data, and records what is still
uncertain — so nobody has to guess where a file or an idea came from.

If you are one of the maintainers below and something here misrepresents your
work, open an issue: it will be fixed.

## Software and engines

| # | Author / project | What this build uses | Code in this repo |
|---|---|---|---|
| 1 | [HarimxChoi](https://github.com/HarimxChoi) — [Google Surf MCP](https://github.com/HarimxChoi/google-surf-mcp) | The search engine core: browser architecture, SERP handling, extraction, auto ontology, research contract. This is the package the build is derived from (MIT). | **Vendored** at `third_party/google-surf-mcp/`, patched in place — see [UPSTREAM.md](UPSTREAM.md) |
| 2 | [Vincent Kaufmann](https://github.com/engram-ae) — [NoAPI Google Search MCP](https://github.com/engram-ae/noapi-google-search-mcp) | A reference implementation for browser-first Google search and content tooling (page fetching, media and feed handling). Ideas and design pressure, not files. | Not vendored — reference only. If we pull code in later, it arrives with its own license text here |
| 3 | [YIJUN KIM (cateyelow)](https://github.com/cateyelow) — [reCAPTCHA IA Solver](https://github.com/cateyelow/recaptcha_ia_solver) | The 14-class reCAPTCHA tile classifier (`yolov8s-cls`) that answers image challenges offline, and the phrase→class resolution logic its design implies. The repository is MIT; the trained weights follow the rules of the toolkit that made them (row 4). | **Vendored model**: `third_party/google-surf-mcp/build/models/recaptcha_classifier.onnx` (20.4 MB, ONNX export of that classifier), driven by our own `captchaClassify.js` |
| 4 | [Ultralytics](https://github.com/ultralytics/ultralytics) — YOLO | The classification architecture and training toolkit that produced the classifier weights. The toolkit is AGPL-3.0, and Ultralytics licenses trained YOLO models under AGPL-3.0 by default. | Not vendored — the trained export is; that is why this repository is AGPL-3.0-only |

## Training data and model provenance

| # | Author / source | What it contributed |
|---|---|---|
| 5 | [DannyLuna](https://huggingface.co/DannyLuna) — [recaptcha-57k-images-dataset](https://huggingface.co/datasets/DannyLuna/recaptcha-57k-images-dataset) | One of the two image sets the classifier was trained on. The dataset card declares `mit`, English, 10K–100K images. |
| 6 | [verytuffcat](https://huggingface.co/verytuffcat) — [recaptcha-dataset](https://huggingface.co/datasets/verytuffcat/recaptcha-dataset) | The second image set. 1K–10K images, `imagefolder` layout. Its dataset card declares the license only as `other`, with no license text attached. |
| 7 | Brian (deathlyface) — [recaptcha-dataset](https://github.com/AdityaJain1030/recaptcha-dataset) | An earlier CAPTCHA image collection. The linked repository states it is forked from deathlyface's original, so Brian's authorship of that collection is documented; whether the verytuffcat set descends from it is not. |
| 8 | [Google](https://storage.googleapis.com/openimages/web/index.html) — Open Images V7 | The corpus behind the `yolov8x-oiv7` detector the upstream solver uses as a fallback for challenge words outside its 14 classes. |

Upstream states the classifier was trained on the merged verytuffcat and
DannyLuna sets (~57k images), 14 classes, `imgsz=128`. We reproduce that here
because it is the only written provenance for the weights we ship.

## Known uncertainties

These are recorded instead of being smoothed over:

- **Brian → verytuffcat is not documented.** That the earlier `recaptcha-dataset`
  collection is a source for the verytuffcat set is a reasonable inference, not a
  fact stated by either project. The earlier collection's own authorship is
  documented (the linked fork names deathlyface as its origin), which is why it is
  credited here.
- **Image rights are worth a check before redistributing weights.** The images
  are reCAPTCHA challenge tiles; the dataset licenses describe the packaging.
  DannyLuna's card says `mit`; verytuffcat's card says `other` and nothing more.
  If you redistribute the bundled ONNX model, that unread second entry is the one
  to look at.
- **YOLO licensing.** Two statements exist for the same model: the exporter
  publishes its work as MIT, while Ultralytics — whose toolkit trained the
  weights — treats trained YOLO models as AGPL-3.0 by default. This repository
  takes the stricter reading: its own files are AGPL-3.0-only, and the vendored
  upstream stays MIT as a separate component. If you believe the MIT reading
  applies to the export, the license choice is more generous than required; it is
  not less safe.
- **We do not ship the Open Images fallback detector.** Only the 14-class
  classifier is bundled (20.4 MB). Challenge words outside those classes go to the
  optional vision tier or to a person, never to a guess.

## Keeping this list honest

This file is meant to grow. If a later version of this build vendors another project
or trains on another dataset, the new entry belongs in the same table, with the
same three facts: what is used, where the license text lives, and whether the
code or only the idea is in the repository.

Software licenses are listed file by file in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
