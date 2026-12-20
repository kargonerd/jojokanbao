# Archive PDF tooling

Repository-level tools for preparing, publishing, and verifying protected Archive
PDF files. They operate across the content pipeline, object storage, EdgeOne,
and the Archive Web module, so they are not owned by a single app or service.

Use the stable root commands rather than invoking files by path:

```bash
pnpm protect:archive-pdf
pnpm verify:archive-pdf
pnpm publish:archive-pdf
pnpm purge:archive-pdf
pnpm finalize:archive-pdf
pnpm sync:rmrb
pnpm backfill:archive-pdf
```

## Files

- `protect.mjs` encodes or decodes the position-dependent byte mask.
- `verify.mjs` checks local files or public URLs, including HTTP Range support.
- `publish.mjs` linearizes, protects, verifies, and uploads selected issues.
- `purge-cache.mjs` submits EdgeOne URL or prefix purge tasks.
- `finalize.mjs` purges public URLs and polls verification until the protected
  objects are visible.
- `sync_rmrb.py` publishes RMRB PDFs to Hugging Face Canonical, then uploads
  immutable Jox media, the issue manifest, and the dataset index to B2 Delivery.
- `delivery.py` stages and publishes the exact Canonical/Delivery patch while
  preserving article content, operator edits, metadata, and calendar gaps.
- `verify_delivery.py` verifies the published manifest and Jox PDF byte ranges
  through the public CDN.
- `backfill.mjs` stages, uploads, and verifies full-issue magazine backfills
  for item-enumerated Jox Delivery datasets (hq/sjzs/rmhb).
- `canonicalize_magazines.py` rebuilds missing Hugging Face Canonical items and
  PDFs from already-published Jox Delivery assets.
- `import_newspaper.py` and `jox_protect.mjs` stage, publish, and verify bulk
  local newspaper PDF archives (`<year>/<YYYY-MM-DD>.pdf`) to both Hugging Face
  Canonical and B2 Delivery (including `catalog.jox` registration).
- `import_magazine_text.py` stages and verifies text+image magazine archives
  (`<year>/json/<YYYY>-<NN>.json` + `<year>/json/images/*`) into both JOJO v1
  Canonical (`canonical/magazines/<id>/`) and Delivery (`delivery/content/magazines/<id>/`
  + `catalog.jox`), converting article HTML into `jojo-semantic-html/1` with
  protected Jox article fragments and image assets.

## Magazine backfill

`backfill.mjs` is the magazine counterpart of `sync_rmrb.py`. Magazine
Datasets enumerate every issue in the dataset index (instead of the
newspaper `itemPath` calendar), so a backfill publishes protected PDF assets,
item manifests, and one dataset-index revision; the reader pickers derive
their issue lists from that index with no frontend change.

```bash
# 1. Stage locally from a <year>/<yyyymm>.pdf tree; nothing is uploaded.
#    Already-published issues are skipped, so re-runs only add missing ones.
pnpm backfill:archive-pdf -- stage --publication sjzs --source <local-root>

# 2. Upload: immutable PDF assets first, then manifests, then the dataset
#    index last (bumping its revision).
pnpm backfill:archive-pdf -- upload --publication sjzs

# 3. Verify every staged issue through the public CDN (magic + sha256).
pnpm backfill:archive-pdf -- verify --publication sjzs
```

Requirements: `rclone` (remote `JOJO_DELIVERY_REMOTE`, default
`jojo-b2-s3:jojo-newspaper`). No Node workspace dependencies — the Jox codec
uses only `node:zlib`. The storage remote can be overridden with
`--remote`; staging never touches HF or Elasticsearch, and magazine
manifests carry no article text (`text: missing`).

## Magazine Canonical backfill

`backfill.mjs` writes Delivery only, so a magazine issue can be readable while
its Canonical item is missing from `luoxiaozhuang/jojokanbao-dataset`.
`canonicalize_magazines.py` fills that gap by decoding the immutable Delivery
PDF asset and rebuilding the Canonical item, PDF asset, dataset entry, and
yearly viewer shard. Jox is a reversible mask, so the recovered PDF is
byte-identical to the published original.

Requirements: `rclone`, `HF_TOKEN` (or the HF CLI login), and
`huggingface_hub` in the Python running the script.

```bash
# 1. Download missing Delivery assets and write Canonical files under tmp/.
python tools/archive-pdf/canonicalize_magazines.py prepare --publication hq

# 2. Commit one year per batch, then dataset.json last; resumable.
python tools/archive-pdf/canonicalize_magazines.py upload --publication hq
```

## Text+image magazine import

`import_magazine_text.py` converts local `<year>/json/<YYYY>-<NN>.json` magazine
datasets (with `<year>/json/images/*`) into JOJO v1 Canonical and Jox Delivery
trees without requiring PDFs. Each article is sanitized into
`jojo-semantic-html/1`, images are converted to `<figure data-asset-id="...">`
with optional `<figcaption>` and protected `.jox` assets, and empty 0-article
issues are skipped and reported.

```bash
# 1. Stage Canonical + Delivery locally (no remote is modified).
#    Pass a clean dateless brand cover via --cover when available.
python tools/archive-pdf/import_magazine_text.py stage \
  --source /path/to/qiusi \
  --work /tmp/jojo-qiushi-stage \
  --dataset-id qiushi \
  --title 求是 \
  --publisher 中共中央机关刊 \
  --cover /path/to/qiushi-brand-cover.jpg

# 2. Verify every staged issue manifest, article fragment, and image asset.
python tools/archive-pdf/import_magazine_text.py verify \
  --work /tmp/jojo-qiushi-stage \
  --dataset-id qiushi

# 3. Publish Canonical to Hugging Face and Delivery to B2, then verify public CDN.
python tools/archive-pdf/import_magazine_text.py publish-hf \
  --work /tmp/jojo-qiushi-stage \
  --dataset-id qiushi
python tools/archive-pdf/import_magazine_text.py publish-b2 \
  --work /tmp/jojo-qiushi-stage \
  --dataset-id qiushi
python tools/archive-pdf/import_magazine_text.py verify-cdn \
  --work /tmp/jojo-qiushi-stage \
  --dataset-id qiushi
```

## Local PDF import

`sync_rmrb.py --source-dir` reads full-issue PDFs named `YYYYMMDD.pdf`
from a local directory instead of fetching pages from the publisher. It goes
through the same linearize, Canonical, and Delivery publishing path, so a
missing archive year can be imported from an offline copy.

```bash
# Stage one date locally; no remote is modified.
pnpm sync:rmrb --date 20130101 --source-dir /path/to/rmrb-pdfs --dry-run

# Publish an inclusive range to HF Canonical and B2 Delivery.
pnpm sync:rmrb --start-date 20130101 --date 20131231 --source-dir /path/to/rmrb-pdfs
```

`sync_rmrb.py` requires `pip install -r tools/archive-pdf/requirements.txt`, plus
the `qpdf`, `node`, and `rclone` executables. It publishes to the Canonical
dataset `luoxiaozhuang/jojokanbao-dataset` (`HF_TOKEN`
or the HF CLI login, and `JOJO_DELIVERY_REMOTE` (then `B2_REMOTE:B2_BUCKET`).

## Archive Delivery cutover

All five Archive readers resolve `catalog.jox` → Dataset index → issue manifest
→ the primary `issue-pdf` asset. Newspaper paths come from `itemPath`; magazine
paths come from `items[].manifestObject`. PDF bytes use the existing Jox object
key and range offset for decoding, including browser downloads. No reader
falls back to the old uppercase directories.

The initial RMRB Delivery calendar ends on **2026-07-18**. Before deploying the
reader change, backfill subsequent dates and verify the CDN. The daily workflow
now uses `--catch-up --reuse-legacy`, resumes after the last committed Delivery
date, and verifies the results. It updates each date separately so a failed run
can continue on retry. `--reuse-legacy` only reads old PDFs as migration input;
it never uploads to the old directory.

```powershell
# Stage one date locally; neither HF nor B2 is modified.
pnpm sync:rmrb --date 20260719 --reuse-legacy --dry-run

# Backfill through the target date, or run the updated daily workflow.
pnpm sync:rmrb --start-date 20260719 --date 20260910 --reuse-legacy

# Purge the metadata URLs listed in .rmrb-sync-work/publication.json, then:
python tools/archive-pdf/verify_delivery.py .rmrb-sync-work/publication.json
```

`--force` fetches the source again and writes a new hash-named Jox PDF. Metadata
uses revalidation cache headers; existing PDFs are never overwritten or deleted.
HF commits require the parent revision; changed B2 metadata stops publication
for a fresh retry. Source PDFs and staged files remain under `.rmrb-sync-work/`
for inspection. `--dry-run` stages each date against the current remote snapshot;
it is not a combined multi-date transaction.

The older `publish.mjs` and masking/cache tools above remain legacy maintenance
tools, not the Jox publisher. Removing old B2 directories is a separate cleanup
after new readers are deployed, data coverage is verified, and old clients are
retired.

Validation:

```powershell
python -m unittest discover -s tools/archive-pdf/tests -v
python -m unittest discover -s tools/jojo-admin/server/tests -p test_rmrb_review_publish.py -v
```
