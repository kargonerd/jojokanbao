#!/usr/bin/env python3
"""Bulk importer for full-issue newspaper PDFs into HF Canonical and B2 Delivery.

Produces the same Canonical + Delivery schema as ``ckxx`` and ``delivery.py``:
- Canonical (HF): ``newspapers/<id>/dataset.json``, ``README.md``,
  ``items/<YYYY>/<MM>/<YYYY-MM-DD>.json.gz``,
  ``assets/pdfs/<YYYY>/<MM>/<YYYY-MM-DD>.pdf`` (linearized), and
  ``data/issues/<YYYY>.jsonl.gz``.
- Delivery (B2): ``content/newspapers/<id>/items/<YYYY>/<MM>/<YYYY-MM-DD>/assets/<sha256>.pdf.jox``,
  ``manifest.jox``, ``index.jox``, and updates ``catalog.jox`` last.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "content-pipeline"))
from jojo_format import _adaptive_calendar, _available_dates, _decode_jox, _transform_jox, _write_jox

CANONICAL_REPO = "luoxiaozhuang/jojokanbao-dataset"
DEFAULT_REMOTE = os.environ.get("JOJO_DELIVERY_REMOTE", "jojo-b2-s3:jojo-newspaper")
DEFAULT_CDN = "https://blacknews.jojokanbao.cn"
MUTABLE_CACHE = "public, max-age=0, must-revalidate"
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
REPO_ROOT = Path(__file__).resolve().parents[2]
JOX_PROTECT = Path(__file__).resolve().with_name("jox_protect.mjs")
DATE_FILE_RE = re.compile(r"^(?:(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2}))\.pdf$", re.IGNORECASE)


def discover_source_pdfs(source_dir: Path) -> list[tuple[date, Path]]:
    """Discover <year>/<YYYY-MM-DD>.pdf or <year>/<YYYYMMDD>.pdf issues."""
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Source directory does not exist: {source_dir}")
    discovered: dict[date, Path] = {}
    for year_dir in sorted(p for p in source_dir.iterdir() if p.is_dir() and re.fullmatch(r"\d{4}", p.name)):
        for entry in sorted(year_dir.iterdir()):
            if not entry.is_file():
                continue
            match = DATE_FILE_RE.fullmatch(entry.name)
            if not match:
                continue
            y, m, d = (match.group(1), match.group(2), match.group(3)) if match.group(1) else (match.group(4), match.group(5), match.group(6))
            if y != year_dir.name:
                continue
            try:
                day = date(int(y), int(m), int(d))
            except ValueError as err:
                print(f"Warning: skipping invalid calendar date {entry}: {err}", file=sys.stderr, flush=True)
                continue
            if day in discovered:
                raise ValueError(f"Duplicate PDF for {day.isoformat()}: {discovered[day]} and {entry}")
            discovered[day] = entry
    if not discovered:
        raise ValueError(f"No dated PDF files found under {source_dir}")
    return sorted(discovered.items(), key=lambda pair: pair[0])


def issue_title(pub_title: str, day: date) -> str:
    return f"{pub_title} {day.year}年{day.month}月{day.day}日"


def write_json_gz(path: Path, value: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    path.write_bytes(gzip.compress(raw, mtime=0))
    return path


def write_json(path: Path, value: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def linearize_pdf(src: Path, dst: Path) -> None:
    """Linearize src into dst atomically using qpdf."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    with src.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            raise ValueError(f"Source file is not a PDF: {src}")
    # Run qpdf against a system /tmp file because Ubuntu's AppArmor profile for
    # qpdf may deny writes under hidden directories such as ~/.gemini.
    dst_tmp = dst.with_suffix(".pdf.tmp")
    dst_tmp.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory(prefix="jojo-qpdf-") as tmp_dir:
        qpdf_out = Path(tmp_dir) / "linearized.pdf"
        result = subprocess.run(
            ["qpdf", "--linearize", str(src), str(qpdf_out)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if result.returncode not in (0, 3):
            raise RuntimeError(f"qpdf --linearize failed ({result.returncode}) for {src}: {result.stderr[:500]}")
        check = subprocess.run(
            ["qpdf", "--check-linearization", str(qpdf_out)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        if check.returncode not in (0, 3) or "no linearization errors" not in f"{check.stdout}\n{check.stderr}":
            raise RuntimeError(f"qpdf --check-linearization failed for {src}: {check.stdout} {check.stderr}")
        shutil.copyfile(qpdf_out, dst_tmp)
    dst_tmp.replace(dst)


def build_availability(dates: list[date]) -> dict[str, Any]:
    start = min(dates).isoformat()
    end = max(dates).isoformat()
    available_pdf = {d.isoformat() for d in dates}
    base = {"startDate": start, "endDate": end}
    return {
        "formatVersion": "jojo-periodical-availability/1",
        "text": _adaptive_calendar(base, set()),
        "pdf": _adaptive_calendar(base, available_pdf),
    }


def build_canonical_item(dataset_id: str, pub_title: str, day: date, size: int, sha256: str, imported_at: str) -> dict[str, Any]:
    iso = day.isoformat()
    compact = day.strftime("%Y%m%d")
    title = issue_title(pub_title, day)
    rel_pdf = f"assets/pdfs/{day:%Y/%m}/{iso}.pdf"
    return {
        "formatVersion": "jojo-item/1",
        "revision": 1,
        "itemId": f"{dataset_id}:{iso}",
        "datasetId": dataset_id,
        "type": "newspaper",
        "title": title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "availability": {"text": "missing", "pdf": "available"},
        "identifiers": {"sourceIssueKey": compact},
        "metadata": {"publishedDate": iso, "issueNumber": None},
        "content": {"schema": "jojo-content/newspaper/1", "pages": [], "articles": [], "placements": []},
        "assets": [
            {
                "id": f"asset:issue-pdf-{sha256[:16]}",
                "type": "pdf",
                "role": "issue-pdf",
                "mediaType": "application/pdf",
                "title": f"{title} 原刊",
                "alt": None,
                "caption": None,
                "size": size,
                "sha256": sha256,
                "path": rel_pdf,
            }
        ],
        "annotations": [],
        "provenance": {
            "source": "archive-pdf",
            "sourceId": compact,
            "sourceFormat": "pdf",
            "sourceSha256": sha256,
            "importedAt": imported_at,
            "importer": "tools/archive-pdf/import_newspaper.py",
        },
        "extensions": {},
    }


def build_delivery_manifest(dataset_id: str, pub_title: str, day: date, size: int, sha256: str) -> dict[str, Any]:
    iso = day.isoformat()
    compact = day.strftime("%Y%m%d")
    title = issue_title(pub_title, day)
    return {
        "formatVersion": "jojo-item-manifest/1",
        "revision": 1,
        "itemId": f"{dataset_id}:{iso}",
        "datasetId": dataset_id,
        "type": "newspaper",
        "title": title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "availability": {"text": "missing", "pdf": "available"},
        "identifiers": {"sourceIssueKey": compact},
        "metadata": {"publishedDate": iso, "issueNumber": None},
        "content": {"schema": "jojo-content/newspaper/1", "articles": []},
        "contentStats": {"articleCount": 0, "availableArticleCount": 0, "missingArticleCount": 0, "characterCount": 0},
        "assets": [
            {
                "id": f"asset:issue-pdf-{sha256[:16]}",
                "type": "pdf",
                "role": "issue-pdf",
                "mediaType": "application/pdf",
                "title": f"{title} 原刊",
                "alt": None,
                "caption": None,
                "object": f"assets/{sha256}.pdf.jox",
                "size": size,
                "sha256": sha256,
            }
        ],
        "exports": [],
    }


def viewer_record_line(dataset_id: str, pub_title: str, day: date, repo: str) -> str:
    iso = day.isoformat()
    record = {
        "publication": pub_title,
        "issueKey": iso,
        "date": iso,
        "issue": None,
        "title": issue_title(pub_title, day),
        "textStatus": "missing",
        "pdfStatus": "available",
        "pdf": f"https://huggingface.co/datasets/{repo}/resolve/main/newspapers/{dataset_id}/assets/pdfs/{day:%Y/%m}/{iso}.pdf",
    }
    return json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"


def stage_newspaper(
    *,
    dataset_id: str,
    pub_title: str,
    description: str,
    source_dir: Path,
    work_dir: Path,
    workers: int,
    skip_linearize: bool = False,
    limit: int | None = None,
    repo: str = CANONICAL_REPO,
) -> dict[str, Any]:
    issues = discover_source_pdfs(source_dir)
    if limit is not None:
        issues = issues[:limit]
    dates = [day for day, _ in issues]
    print(f"Discovered {len(issues)} issues ({dates[0]} .. {dates[-1]})", flush=True)

    canonical_root = work_dir / "canonical" / "newspapers" / dataset_id
    delivery_root = work_dir / "delivery"
    imported_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    # Step 1: Linearize PDFs (resumable) and build Canonical item + Delivery manifest metadata.
    def prepare_one(pair: tuple[date, Path]) -> dict[str, Any]:
        day, src_pdf = pair
        iso = day.isoformat()
        suffix = f"{day:%Y/%m}/{iso}"
        canon_pdf = canonical_root / "assets" / "pdfs" / f"{suffix}.pdf"
        canon_item_path = canonical_root / "items" / f"{suffix}.json.gz"
        manifest_key = f"content/newspapers/{dataset_id}/items/{suffix}/manifest.jox"
        manifest_path = delivery_root / manifest_key

        if not (canon_pdf.is_file() and canon_pdf.stat().st_size > 100):
            if skip_linearize:
                canon_pdf.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_pdf, canon_pdf)
            else:
                linearize_pdf(src_pdf, canon_pdf)

        with canon_pdf.open("rb") as stream:
            sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
        size = canon_pdf.stat().st_size

        asset_key = f"content/newspapers/{dataset_id}/items/{suffix}/assets/{sha256}.pdf.jox"
        asset_path = delivery_root / asset_key

        # Check if item and manifest are already up to date with the exact sha256.
        need_item = True
        if canon_item_path.is_file():
            try:
                existing_item = json.loads(gzip.decompress(canon_item_path.read_bytes()))
                if existing_item.get("assets", [{}])[0].get("sha256") == sha256:
                    need_item = False
            except Exception:
                pass
        if need_item:
            item = build_canonical_item(dataset_id, pub_title, day, size, sha256, imported_at)
            write_json_gz(canon_item_path, item)

        need_manifest = True
        if manifest_path.is_file():
            try:
                existing_manifest = _decode_jox(manifest_path, manifest_key)
                if existing_manifest.get("assets", [{}])[0].get("sha256") == sha256:
                    need_manifest = False
            except Exception:
                pass
        if need_manifest:
            manifest = build_delivery_manifest(dataset_id, pub_title, day, size, sha256)
            _write_jox(manifest_path, manifest_key, manifest)

        need_asset = not (asset_path.is_file() and asset_path.stat().st_size == size)
        return {
            "date": iso,
            "src": str(canon_pdf),
            "dst": str(asset_path),
            "key": asset_key,
            "expectedSha256": sha256,
            "size": size,
            "needAsset": need_asset,
        }

    records: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(prepare_one, pair): pair[0] for pair in issues}
        for count, future in enumerate(as_completed(futures), 1):
            records.append(future.result())
            if count % 500 == 0 or count == len(issues):
                print(f"Prepared metadata & linearized {count}/{len(issues)}", flush=True)

    records.sort(key=lambda row: row["date"])

    # Step 2: Fast Jox asset masking via Node worker_threads.
    jox_tasks = [
        {"src": row["src"], "dst": row["dst"], "key": row["key"], "expectedSha256": row["expectedSha256"]}
        for row in records
        if row["needAsset"]
    ]
    batch_file = work_dir / "jox_tasks.jsonl"
    batch_file.parent.mkdir(parents=True, exist_ok=True)
    batch_file.write_text(
        "".join(json.dumps(t, ensure_ascii=False) + "\n" for t in jox_tasks),
        encoding="utf-8",
    )
    if jox_tasks:
        print(f"Encoding {len(jox_tasks)} Jox PDF assets with {workers} Node workers...", flush=True)
        subprocess.run(
            ["node", str(JOX_PROTECT), "--batch", str(batch_file), "--workers", str(workers)],
            check=True,
        )
    else:
        print("All Jox PDF assets already staged.", flush=True)

    # Step 3: Canonical dataset.json, README.md, and yearly viewer shards.
    availability = build_availability(dates)
    dataset = {
        "formatVersion": "jojo-dataset/1",
        "datasetId": dataset_id,
        "type": "newspaper",
        "title": pub_title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "aiEnabled": False,
        "description": description,
        "itemPath": "items/{YYYY}/{MM}/{YYYY-MM-DD}.json.gz",
        "availability": availability,
    }
    write_json(canonical_root / "dataset.json", dataset)
    (canonical_root / "README.md").write_text(
        f"# {pub_title}\n\n"
        f"《{pub_title}》整期 PDF 数据集（{dates[0].year}—{dates[-1].year}，共 {len(dates)} 期）。"
        f"当前仅提供期级 PDF，文章文本状态明确为 `missing`。\n\n"
        "- `data/issues/*.jsonl.gz`：按年份分片的期级索引。\n"
        "- `items/`：每期规范化元数据。\n"
        "- `assets/pdfs/`：使用日期命名的原始整期 PDF。\n",
        encoding="utf-8",
    )

    by_year: dict[int, list[date]] = {}
    for d in dates:
        by_year.setdefault(d.year, []).append(d)
    for year, year_dates in sorted(by_year.items()):
        shard = canonical_root / "data" / "issues" / f"{year}.jsonl.gz"
        shard.parent.mkdir(parents=True, exist_ok=True)
        payload = "".join(viewer_record_line(dataset_id, pub_title, d, repo) for d in year_dates).encode("utf-8")
        shard.write_bytes(gzip.compress(payload, mtime=0))

    # Step 4: Delivery index.jox
    index_key = f"content/newspapers/{dataset_id}/index.jox"
    index_doc = {
        "formatVersion": "jojo-delivery-index/1",
        "revision": 1,
        "datasetId": dataset_id,
        "type": "newspaper",
        "title": pub_title,
        "language": "zh-CN",
        "description": description,
        "publicationStatus": "published",
        "access": "public",
        "aiEnabled": False,
        "itemPath": "items/{YYYY}/{MM}/{YYYY-MM-DD}/manifest.jox",
        "availability": availability,
    }
    _write_jox(delivery_root / index_key, index_key, index_doc)

    summary = {
        "datasetId": dataset_id,
        "title": pub_title,
        "count": len(records),
        "startDate": dates[0].isoformat(),
        "endDate": dates[-1].isoformat(),
        "years": sorted(str(y) for y in by_year),
        "indexKey": index_key,
        "totalBytes": sum(r["size"] for r in records),
        "records": [
            {
                "date": r["date"],
                "sha256": r["expectedSha256"],
                "size": r["size"],
                "asset": r["key"],
                "manifest": f"content/newspapers/{dataset_id}/items/{r['date'][:4]}/{r['date'][5:7]}/{r['date']}/manifest.jox",
            }
            for r in records
        ],
    }
    write_json(work_dir / "stage-summary.json", summary)
    print(f"Stage complete: {len(records)} issues ({summary['totalBytes'] / 1024**3:.2f} GiB)", flush=True)
    return summary


def publish_hf(*, dataset_id: str, pub_title: str, work_dir: Path, repo: str = CANONICAL_REPO) -> None:
    if os.environ.get("all_proxy", "").startswith("socks"):
        del os.environ["all_proxy"]
    if os.environ.get("ALL_PROXY", "").startswith("socks"):
        del os.environ["ALL_PROXY"]
    from huggingface_hub import CommitOperationAdd, HfApi, hf_hub_download

    summary = json.loads((work_dir / "stage-summary.json").read_text(encoding="utf-8"))
    canonical_root = work_dir / "canonical" / "newspapers" / dataset_id
    state_path = work_dir / "hf-state.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {"years": {}}

    api = HfApi(token=os.getenv("HF_TOKEN") or None)
    parent = api.repo_info(repo, repo_type="dataset", expand=["sha"], timeout=30).sha

    by_year: dict[str, list[dict[str, Any]]] = {}
    for row in summary["records"]:
        by_year.setdefault(row["date"][:4], []).append(row)

    for year in sorted(by_year):
        if state["years"].get(year) == "uploaded":
            print(f"HF {year}: already uploaded", flush=True)
            continue
        operations: list[Any] = []
        for row in by_year[year]:
            iso = row["date"]
            suffix = f"{iso[:4]}/{iso[5:7]}/{iso}"
            operations.append(
                CommitOperationAdd(
                    f"newspapers/{dataset_id}/items/{suffix}.json.gz",
                    str(canonical_root / "items" / f"{suffix}.json.gz"),
                )
            )
            operations.append(
                CommitOperationAdd(
                    f"newspapers/{dataset_id}/assets/pdfs/{suffix}.pdf",
                    str(canonical_root / "assets" / "pdfs" / f"{suffix}.pdf"),
                )
            )
        shard = canonical_root / "data" / "issues" / f"{year}.jsonl.gz"
        if shard.is_file():
            operations.append(CommitOperationAdd(f"newspapers/{dataset_id}/data/issues/{year}.jsonl.gz", str(shard)))

        for attempt in range(1, 4):
            try:
                parent = api.repo_info(repo, repo_type="dataset", expand=["sha"], timeout=30).sha
                commit = api.create_commit(
                    repo,
                    repo_type="dataset",
                    parent_commit=parent,
                    commit_message=f"Import {pub_title} ({dataset_id}) {year} PDFs ({len(by_year[year])} issues)",
                    operations=operations,
                )
                parent = commit.oid
                break
            except Exception as err:
                if attempt == 3:
                    raise
                print(f"HF {year} commit retry ({attempt}/3): {err}", file=sys.stderr, flush=True)
                time.sleep(5 * attempt)

        state["years"][year] = "uploaded"
        write_json(state_path, state)
        print(f"HF {year}: uploaded {len(by_year[year])} issues ({parent[:8]})", flush=True)

    if state.get("metadata") != "uploaded":
        parent = api.repo_info(repo, repo_type="dataset", expand=["sha"], timeout=30).sha
        operations = [
            CommitOperationAdd(f"newspapers/{dataset_id}/dataset.json", str(canonical_root / "dataset.json")),
            CommitOperationAdd(f"newspapers/{dataset_id}/README.md", str(canonical_root / "README.md")),
        ]
        try:
            existing_readme = Path(hf_hub_download(repo, "newspapers/README.md", repo_type="dataset", revision=parent)).read_text(encoding="utf-8")
            bullet = f"- [`{dataset_id}/`]({dataset_id}/)：{pub_title}"
            if bullet not in existing_readme:
                updated_readme = existing_readme.rstrip() + "\n" + bullet + "\n"
                readme_local = work_dir / "newspapers_README.md"
                readme_local.write_text(updated_readme, encoding="utf-8")
                operations.append(CommitOperationAdd("newspapers/README.md", str(readme_local)))
        except Exception as err:
            print(f"Warning: skipping newspapers/README.md update: {err}", file=sys.stderr)
        commit = api.create_commit(
            repo,
            repo_type="dataset",
            parent_commit=parent,
            commit_message=f"Publish {pub_title} ({dataset_id}) Canonical dataset metadata",
            operations=operations,
        )
        state["metadata"] = "uploaded"
        write_json(state_path, state)
        print(f"HF metadata uploaded ({commit.oid[:8]})", flush=True)


def rclone_cache_flags(remote: str, cache: str) -> list[str]:
    if not remote.startswith("jojo-b2-native"):
        # S3-compatible remotes (e.g. jojo-b2-s3) store Cache-Control via rclone metadata.
        return ["--metadata", "--metadata-set", f"cache-control={cache}"]
    return [
        "--header-upload",
        f"Cache-Control: {cache}",
        "--header-upload",
        f"X-Bz-Info-b2-cache-control: {quote(cache, safe='')}",
    ]


def load_b2_routes(path: Path) -> list[dict[str, str]]:
    """Load verified loopback Clash HTTP proxies from b2_proxy.py routes.json."""
    rows = json.loads(path.read_text(encoding="utf-8")).get("routes", [])
    if not rows:
        raise ValueError(f"No routes found in {path}")
    routes: list[dict[str, str]] = []
    for row in rows:
        proxy = str(row["proxy"])
        parsed = urlsplit(proxy)
        if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port:
            raise ValueError(f"Only loopback HTTP proxies are supported: {proxy}")
        routes.append({"id": str(row["id"]), "proxy": proxy})
    return routes


def proxy_env(proxy_url: str | None) -> dict[str, str]:
    env = dict(os.environ)
    for key in ("http_proxy", "https_proxy", "all_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"):
        env.pop(key, None)
    if proxy_url:
        env["HTTP_PROXY"] = proxy_url
        env["HTTPS_PROXY"] = proxy_url
    return env


def rclone_copy(
    src: Path,
    dst: str,
    *,
    immutable: bool,
    filters: list[str] | None = None,
    transfers: int = 24,
    checkers: int = 32,
    extra_args: list[str] | None = None,
    env: dict[str, str] | None = None,
) -> None:
    cache = IMMUTABLE_CACHE if immutable else MUTABLE_CACHE
    cmd = [
        "rclone",
        "copy",
        str(src),
        dst,
        "--s3-no-check-bucket",
        "--transfers",
        str(transfers),
        "--checkers",
        str(checkers),
        "--retries",
        "5",
        "--low-level-retries",
        "10",
        "--stats",
        "30s",
        "--stats-one-line",
        *rclone_cache_flags(dst, cache),
        *(["--immutable", "--checksum"] if immutable else ["--ignore-times", "--checksum"]),
        *(filters or []),
        *(extra_args or []),
    ]
    print("$ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True, env=env)


def rclone_copyto(src: Path, dst: str, *, immutable: bool = False, env: dict[str, str] | None = None) -> None:
    cache = IMMUTABLE_CACHE if immutable else MUTABLE_CACHE
    cmd = [
        "rclone",
        "copyto",
        str(src),
        dst,
        "--s3-no-check-bucket",
        "--retries",
        "5",
        "--low-level-retries",
        "10",
        *rclone_cache_flags(dst, cache),
        *(["--immutable", "--checksum"] if immutable else ["--ignore-times"]),
    ]
    print("$ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True, env=env)


def rclone_list_files(remote_dir: str, *, include_pattern: str, env: dict[str, str] | None = None) -> set[str]:
    result = subprocess.run(
        ["rclone", "lsf", "-R", "--files-only", "--include", include_pattern, remote_dir],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    if result.returncode != 0:
        return set()
    return {line.strip() for line in result.stdout.splitlines() if line.strip()}


def rclone_copy_sharded(
    src: Path,
    dst: str,
    *,
    rel_paths: list[str],
    routes: list[dict[str, str]],
    work_dir: Path,
    stage_name: str,
    immutable: bool,
    transfers_per_route: int = 4,
) -> None:
    """Upload rel_paths concurrently across verified local proxy routes, retrying failed shards on healthy routes."""
    if not rel_paths:
        print(f"{stage_name}: nothing to upload.", flush=True)
        return
    shards_dir = work_dir / "b2-shards"
    shards_dir.mkdir(parents=True, exist_ok=True)
    pending = list(rel_paths)
    healthy = list(routes)

    for round_idx in range(1, 4):
        buckets: list[list[str]] = [[] for _ in healthy]
        for idx, rel in enumerate(pending):
            buckets[idx % len(healthy)].append(rel)
        active = [(route, bucket) for route, bucket in zip(healthy, buckets) if bucket]
        print(
            f"{stage_name} (round {round_idx}): {len(pending)} files across {len(active)} routes "
            f"({transfers_per_route} transfers/route)",
            flush=True,
        )

        def run_shard(pair: tuple[dict[str, str], list[str]]) -> tuple[dict[str, str], list[str], Exception | None]:
            route, files = pair
            shard_file = shards_dir / f"{stage_name}-r{round_idx}-{route['id']}.txt"
            shard_file.write_text("\n".join(files) + "\n", encoding="utf-8")
            try:
                rclone_copy(
                    src,
                    dst,
                    immutable=immutable,
                    transfers=transfers_per_route,
                    checkers=max(8, transfers_per_route * 2),
                    extra_args=["--files-from", str(shard_file), "--no-traverse"],
                    env=proxy_env(route["proxy"]),
                )
                return route, files, None
            except Exception as err:
                print(f"Route {route['id']} shard failed ({len(files)} files): {err}", file=sys.stderr, flush=True)
                return route, files, err

        failed_files: list[str] = []
        next_healthy: list[dict[str, str]] = []
        with ThreadPoolExecutor(max_workers=len(active)) as pool:
            for route, files, err in pool.map(run_shard, active):
                if err is None:
                    next_healthy.append(route)
                else:
                    failed_files.extend(files)

        if not failed_files:
            return
        if not next_healthy:
            raise RuntimeError(f"{stage_name}: all {len(active)} routes failed")
        pending = failed_files
        healthy = next_healthy
    raise RuntimeError(f"{stage_name}: {len(pending)} files still failed after retries")


def update_catalog(
    *,
    dataset_id: str,
    pub_title: str,
    remote: str,
    work_dir: Path,
    dry_run: bool = False,
    env: dict[str, str] | None = None,
) -> Path:
    remote = remote.rstrip("/")
    remote_catalog = work_dir / "remote" / "catalog.jox"
    remote_catalog.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["rclone", "copyto", f"{remote}/catalog.jox", str(remote_catalog), "--retries", "3"], check=True, env=env)
    catalog = _decode_jox(remote_catalog, "catalog.jox")
    if catalog.get("formatVersion") != "jojo-catalog/1" or not isinstance(catalog.get("datasets"), list):
        raise ValueError("Unexpected remote catalog.jox format")

    new_entry = {
        "datasetId": dataset_id,
        "type": "newspaper",
        "title": pub_title,
        "language": "zh-CN",
        "indexObject": f"content/newspapers/{dataset_id}/index.jox",
        "publicationStatus": "published",
        "access": "public",
        "aiEnabled": False,
    }
    datasets = [d for d in catalog["datasets"] if d.get("datasetId") != dataset_id]
    datasets.append(new_entry)
    datasets.sort(key=lambda d: str(d.get("datasetId", "")))
    catalog["datasets"] = datasets
    catalog["revision"] = int(time.time() * 1000)
    catalog["updatedAt"] = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    out = work_dir / "delivery" / "catalog.jox"
    _write_jox(out, "catalog.jox", catalog)
    decoded = _decode_jox(out, "catalog.jox")
    if not any(d.get("datasetId") == dataset_id for d in decoded["datasets"]):
        raise RuntimeError("Catalog round-trip verification failed")
    if not dry_run:
        rclone_copyto(out, f"{remote}/catalog.jox", immutable=False, env=env)
    print(f"Catalog updated with {dataset_id} ({len(datasets)} datasets, rev {catalog['revision']})", flush=True)
    return out


def publish_b2(
    *,
    dataset_id: str,
    pub_title: str,
    work_dir: Path,
    remote: str = DEFAULT_REMOTE,
    skip_catalog: bool = False,
    b2_routes: Path | None = None,
) -> None:
    remote = remote.rstrip("/")
    delivery_root = work_dir / "delivery"
    items_local = delivery_root / "content" / "newspapers" / dataset_id / "items"
    items_remote = f"{remote}/content/newspapers/{dataset_id}/items"
    index_key = f"content/newspapers/{dataset_id}/index.jox"
    routes = load_b2_routes(b2_routes) if b2_routes else None
    primary_env = proxy_env(routes[0]["proxy"]) if routes else None

    if routes:
        prefix = f"content/newspapers/{dataset_id}/items/"
        summary_path = work_dir / "stage-summary.json"
        if summary_path.is_file():
            summary = json.loads(summary_path.read_text(encoding="utf-8"))
            all_pdfs = [r["asset"].removeprefix(prefix) for r in summary["records"]]
            all_manifests = [r["manifest"].removeprefix(prefix) for r in summary["records"]]
        else:
            all_pdfs = sorted(p.relative_to(items_local).as_posix() for p in items_local.rglob("*.pdf.jox"))
            all_manifests = sorted(p.relative_to(items_local).as_posix() for p in items_local.rglob("manifest.jox"))

        print(f"1/4 Checking existing remote Jox PDFs via {routes[0]['id']}...", flush=True)
        existing_pdfs = rclone_list_files(items_remote, include_pattern="*.pdf.jox", env=primary_env)
        remaining_pdfs = [rel for rel in all_pdfs if rel not in existing_pdfs]
        print(f"1/4 Uploading {len(remaining_pdfs)}/{len(all_pdfs)} immutable Jox PDF assets across {len(routes)} routes...", flush=True)
        rclone_copy_sharded(
            items_local,
            items_remote,
            rel_paths=remaining_pdfs,
            routes=routes,
            work_dir=work_dir,
            stage_name="pdfs",
            immutable=True,
            transfers_per_route=4,
        )
        print("1/4 Verifying all immutable Jox PDFs on remote...", flush=True)
        rclone_copy(
            items_local,
            items_remote,
            immutable=True,
            filters=["--filter", "+ **/*.pdf.jox", "--filter", "- **"],
            transfers=16,
            env=primary_env,
        )

        print(f"2/4 Uploading {len(all_manifests)} item manifests across {len(routes)} routes...", flush=True)
        rclone_copy_sharded(
            items_local,
            items_remote,
            rel_paths=all_manifests,
            routes=routes,
            work_dir=work_dir,
            stage_name="manifests",
            immutable=False,
            transfers_per_route=8,
        )
    else:
        print("1/4 Uploading immutable Jox PDF assets...", flush=True)
        rclone_copy(
            items_local,
            items_remote,
            immutable=True,
            filters=["--filter", "+ **/*.pdf.jox", "--filter", "- **"],
            transfers=24,
        )

        print("2/4 Uploading item manifests...", flush=True)
        rclone_copy(
            items_local,
            items_remote,
            immutable=False,
            filters=["--filter", "+ **/manifest.jox", "--filter", "- **"],
            transfers=32,
        )

    print("3/4 Uploading dataset index.jox...", flush=True)
    rclone_copyto(delivery_root / index_key, f"{remote}/{index_key}", immutable=False, env=primary_env)

    if not skip_catalog:
        print("4/4 Updating catalog.jox...", flush=True)
        update_catalog(dataset_id=dataset_id, pub_title=pub_title, remote=remote, work_dir=work_dir, env=primary_env)


def verify_cdn(*, dataset_id: str, work_dir: Path, origin: str = DEFAULT_CDN, sample_count: int = 10) -> None:
    import requests

    summary = json.loads((work_dir / "stage-summary.json").read_text(encoding="utf-8"))
    records = summary["records"]
    origin = origin.rstrip("/") + "/"

    with requests.Session() as session:
        session.headers.update({"User-Agent": "JOJO-Verify/1.0"})
        def fetch_jox(key: str) -> dict[str, Any]:
            resp = session.get(urljoin(origin, key), headers={"Cache-Control": "no-cache"}, timeout=30)
            resp.raise_for_status()
            return json.loads(gzip.decompress(_transform_jox(resp.content, key)))

        catalog = fetch_jox("catalog.jox")
        if not any(d.get("datasetId") == dataset_id for d in catalog.get("datasets", [])):
            raise RuntimeError(f"CDN catalog.jox does not contain {dataset_id}")
        index = fetch_jox(summary["indexKey"])
        available = _available_dates(index["availability"]["pdf"])
        if len(available) != len(records):
            raise RuntimeError(f"CDN index date count {len(available)} != staged {len(records)}")

        # Pick evenly spaced samples plus first, last, and 1976-09-10 if present.
        chosen_idx = sorted({0, len(records) - 1, *(i * (len(records) - 1) // max(1, sample_count - 1) for i in range(sample_count))})
        samples = [records[i] for i in chosen_idx]
        for target_date in ("1976-09-10", "1949-10-01"):
            found = next((r for r in records if r["date"] == target_date), None)
            if found and found not in samples:
                samples.append(found)

        for row in samples:
            manifest = fetch_jox(row["manifest"])
            pdf = next(a for a in manifest["assets"] if a.get("role") == "issue-pdf")
            asset_key = row["manifest"].removesuffix("manifest.jox") + pdf["object"]
            if asset_key != row["asset"] or row["date"] not in available:
                raise RuntimeError(f"Manifest/asset mismatch for {row['date']}")
            with session.get(
                urljoin(origin, asset_key),
                params={"v": pdf["sha256"]},
                headers={"Range": "bytes=0-63"},
                timeout=30,
                stream=True,
            ) as resp:
                if resp.status_code != 206:
                    raise RuntimeError(f"Expected 206 Range for {asset_key}, got {resp.status_code}")
                if resp.headers.get("Content-Range") != f"bytes 0-63/{pdf['size']}":
                    raise RuntimeError(f"Unexpected Content-Range for {asset_key}: {resp.headers.get('Content-Range')}")
                decoded = _transform_jox(resp.content, asset_key)
                if not decoded.startswith(b"%PDF-"):
                    raise RuntimeError(f"Invalid Jox PDF magic for {asset_key}")
        print(f"CDN verify OK: catalog + index ({len(available)} dates) + {len(samples)} issue PDF ranges", flush=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--dataset-id", required=True)
        p.add_argument("--title", required=True)
        p.add_argument("--work", type=Path, default=None)

    p_stage = sub.add_parser("stage")
    add_common(p_stage)
    p_stage.add_argument("--description", default=None)
    p_stage.add_argument("--source", type=Path, required=True)
    p_stage.add_argument("--workers", type=int, default=16)
    p_stage.add_argument("--skip-linearize", action="store_true")
    p_stage.add_argument("--limit", type=int, default=None)
    p_stage.add_argument("--repo", default=CANONICAL_REPO)

    p_hf = sub.add_parser("publish-hf")
    add_common(p_hf)
    p_hf.add_argument("--repo", default=CANONICAL_REPO)

    p_b2 = sub.add_parser("publish-b2")
    add_common(p_b2)
    p_b2.add_argument("--remote", default=DEFAULT_REMOTE)
    p_b2.add_argument("--skip-catalog", action="store_true")
    p_b2.add_argument("--b2-routes", type=Path, default=None)

    p_cat = sub.add_parser("update-catalog")
    add_common(p_cat)
    p_cat.add_argument("--remote", default=DEFAULT_REMOTE)
    p_cat.add_argument("--dry-run", action="store_true")

    p_ver = sub.add_parser("verify")
    add_common(p_ver)
    p_ver.add_argument("--origin", default=DEFAULT_CDN)
    p_ver.add_argument("--samples", type=int, default=12)

    return parser.parse_args()


def main() -> None:
    args = parse_args()
    work_dir = args.work or Path("tmp") / "newspaper-import" / args.dataset_id
    if args.command == "stage":
        desc = args.description or f"《{args.title}》整期 PDF 数据集；当前尚无文章级文本目录。"
        stage_newspaper(
            dataset_id=args.dataset_id,
            pub_title=args.title,
            description=desc,
            source_dir=args.source,
            work_dir=work_dir,
            workers=args.workers,
            skip_linearize=args.skip_linearize,
            limit=args.limit,
            repo=args.repo,
        )
    elif args.command == "publish-hf":
        publish_hf(dataset_id=args.dataset_id, pub_title=args.title, work_dir=work_dir, repo=args.repo)
    elif args.command == "publish-b2":
        publish_b2(
            dataset_id=args.dataset_id,
            pub_title=args.title,
            work_dir=work_dir,
            remote=args.remote,
            skip_catalog=args.skip_catalog,
            b2_routes=args.b2_routes,
        )
    elif args.command == "update-catalog":
        update_catalog(dataset_id=args.dataset_id, pub_title=args.title, remote=args.remote, work_dir=work_dir, dry_run=args.dry_run)
    elif args.command == "verify":
        verify_cdn(dataset_id=args.dataset_id, work_dir=work_dir, origin=args.origin, sample_count=args.samples)


if __name__ == "__main__":
    main()
