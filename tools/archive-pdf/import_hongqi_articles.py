#!/usr/bin/env python3
"""Enrich existing Hongqi Canonical issues from the v0.2.0 SQLite release."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from contextlib import closing
from copy import deepcopy
from dataclasses import dataclass, field
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile


SOURCE = "Oranger579/hongqi-archive"
DATA_TAG = "v0.2.0"
NAMESPACE = "hongqiArchive"
OCR_NOTICE = "正文来自档案馆 OCR 识别与整理，引用前请核对原刊扫描件。"
BLACK_AND_WHITE = "bac0bd32-9bae-4719-8f7e-9cd2bd3bb269"
COLOR = "32dc231c-47be-4703-bd06-618f77addd8f"
IDENTICAL_197507 = {
    "2c1e7af3-1eb3-4fdc-88be-78b70dffb524",
    "96a05f33-7f74-44c3-a260-72f9e23c2302",
}
ISSUE_KEY = re.compile(r"[0-9]{6}")

VERIFIED_PAGE_MAP = Path(__file__).with_name("hongqi_verified_page_map.json")


@dataclass
class Article:
    row: sqlite3.Row
    aliases: list[sqlite3.Row] = field(default_factory=list)

    @property
    def id(self) -> str:
        return f"article:{self.row['article_id']}"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def item_path(key: str) -> Path:
    return Path("items") / key[:4] / f"{key}.json.gz"


def issue_keys(issue: sqlite3.Row) -> tuple[str, str | None]:
    year, order, label = issue["year"], issue["issue_order"], issue["label"]
    if not 1000 <= year <= 9999 or not (1 <= order <= 24 or order in (101, 102)):
        raise ValueError(f"Unsupported issue: {year} / {order} ({label})")
    number = {101: 91, 102: 92}.get(order, order)
    key = f"{year}{number:02d}"
    # The released combined labels use 、 and describe consecutive pairs.
    alias = f"{year}{order + 1:02d}" if order < 24 and "、" in label else None
    return key, alias


def source_article(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "articleId": row["article_id"],
        "resourceId": row["resource_id"],
        "pdfPage": row["pdf_page"],
        "pdfEndPage": row["pdf_end_page"],
        "printedPage": row["printed_page"],
    }


def article_summary(row: sqlite3.Row) -> dict:
    return {**source_article(row), "title": row["title"]}


def article_signature(row: sqlite3.Row) -> tuple:
    return tuple(row[name] for name in (
        "article_id", "title", "authors", "body", "pdf_page", "pdf_end_page", "printed_page"
    ))


def edition_key(row: sqlite3.Row) -> tuple:
    return row["title"].strip(), row["authors"].strip(), row["pdf_page"]


def select_articles(key: str, rows: dict[str, list], rule: dict | None, report: dict) -> tuple:
    resource_ids = sorted(rows)
    if len(resource_ids) == 1 and rule is None:
        primary = resource_ids[0]
        return primary, [Article(row) for row in rows[primary]]

    identical = (
        key == "197507"
        and set(rows) == IDENTICAL_197507
        and sorted(map(article_signature, rows[resource_ids[0]]))
        == sorted(map(article_signature, rows[resource_ids[1]]))
    )
    known_editions = key == "196124" and set(rows) == {BLACK_AND_WHITE, COLOR}
    if rule is None:
        if identical:
            rule = {"primaryResourceId": resource_ids[0]}
        elif known_editions:
            rule = {"primaryResourceId": BLACK_AND_WHITE, "keepAlternateArticles": True}
        else:
            report["unresolvedCollisions"].append({"itemKey": key, "resourceIds": resource_ids})
            return None, []

    primary = rule["primaryResourceId"]
    if primary not in rows:
        raise ValueError(f"{key}: collision policy resource {primary!r} is absent")
    selected = [Article(row) for row in rows[primary]]
    keep_alternates = rule.get("keepAlternateArticles", False)
    # Exact duplicates share the source article ID. Across editions, match
    # the title, byline and start page only when there is a single candidate.
    by_signature = {article_signature(article.row): article for article in selected}
    by_edition = defaultdict(list)
    if known_editions or keep_alternates:
        for article in selected:
            by_edition[edition_key(article.row)].append(article)

    record = {
        "itemKey": key,
        "kind": "identical" if identical else "alternateEditions",
        "primaryResourceId": primary,
        "alternateResourceIds": [rid for rid in resource_ids if rid != primary],
        "mergedArticles": [],
        "retainedAlternateArticles": [],
        "excludedArticles": [],
    }
    for rid in record["alternateResourceIds"]:
        alternate_editions = Counter(map(edition_key, rows[rid]))
        for row in rows[rid]:
            match = by_signature.get(article_signature(row))
            edition = edition_key(row)
            candidates = by_edition.get(edition, [])
            if match is None and len(candidates) == alternate_editions[edition] == 1:
                match = candidates[0]
            if match is not None:
                match.aliases.append(row)
                record["mergedArticles"].append({
                    "articleId": match.id, "source": article_summary(row)
                })
            elif keep_alternates:
                selected.append(Article(row))
                record["retainedAlternateArticles"].append(article_summary(row))
            else:
                record["excludedArticles"].append(article_summary(row))

    if record["alternateResourceIds"]:
        report["collisions"].append(record)
    return primary, selected


def read_object(path: Path) -> dict:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object: {path}")
    return value


def validate_page_rule(rule: dict, context: str, *, article: bool = False) -> None:
    allowed = {"offset", "unverified", "start", "end"} if article else {
        "offset", "pageCount", "unverified", "articles"
    }
    if not isinstance(rule, dict) or rule.keys() - allowed:
        raise ValueError(f"{context}: invalid page-map rule")
    for key in rule.keys() & {"offset", "pageCount", "start", "end"}:
        if type(rule[key]) is not int or (key != "offset" and rule[key] < 1):
            raise ValueError(f"{context}: invalid {key}")
    if "unverified" in rule and type(rule["unverified"]) is not bool:
        raise ValueError(f"{context}: unverified must be a boolean")
    if ("start" in rule) != ("end" in rule) or ("start" in rule and "offset" in rule):
        raise ValueError(f"{context}: use both start/end or an offset")
    if "articles" in rule:
        if not isinstance(rule["articles"], dict):
            raise ValueError(f"{context}: articles must be an object")
        for key, override in rule["articles"].items():
            validate_page_rule(override, f"{context}/{key}", article=True)


def read_page_map(path: Path | None) -> dict:
    mapping = read_object(path) if path else {}
    if mapping.keys() - {"items", "resources"}:
        raise ValueError("Page-map keys must be items or resources")
    for scope, rules in mapping.items():
        if not isinstance(rules, dict):
            raise ValueError(f"Page-map {scope} must be an object")
        for key, rule in rules.items():
            validate_page_rule(rule, f"{scope}/{key}")
    return mapping


def read_collision_policy(path: Path | None) -> dict:
    policy = read_object(path) if path else {}
    for key, rule in policy.items():
        if (not ISSUE_KEY.fullmatch(key) or not isinstance(rule, dict)
                or rule.keys() - {"primaryResourceId", "keepAlternateArticles"}
                or not isinstance(rule.get("primaryResourceId"), str)
                or type(rule.get("keepAlternateArticles", False)) is not bool):
            raise ValueError(f"{key}: invalid collision policy")
    return policy


def verified_offset(rule: dict, resource_id: str, start: int, end: int) -> int | None:
    if rule.get("resourceId", resource_id) != resource_id:
        return None
    if type(start) is not int or type(end) is not int or not 1 <= start <= end:
        return None
    if "maxAlignedSourcePage" in rule:
        return 0 if end <= rule["maxAlignedSourcePage"] else None
    for segment in rule.get("segments", []):
        if segment["sourceStart"] <= start <= end <= segment["sourceEnd"]:
            return segment["offset"]
    return None


def mapped_pages(
    article: Article, primary: str, item_rule: dict, resource_rule: dict,
    audit_rule: dict, pdf: dict,
) -> tuple[tuple[int, int] | None, str | None]:
    row = article.row
    start, end = row["pdf_page"], row["pdf_end_page"]
    absolute = None
    audited_count = audit_rule.get("pageCount")
    count = audited_count or pdf.get("pageCount")
    is_primary = row["resource_id"] == primary
    audit_offset = verified_offset(audit_rule, row["resource_id"], start, end) if is_primary else None
    verified = audit_offset is not None
    offset = audit_offset if verified else 0
    for rule, can_verify in (
        (item_rule, is_primary),
        (resource_rule, True),
        (item_rule.get("articles", {}).get(row["article_id"], {}), True),
        (resource_rule.get("articles", {}).get(row["article_id"], {}), True),
    ):
        count = rule.get("pageCount", count)
        if "offset" in rule:
            offset, absolute = rule["offset"], None
        if "start" in rule:
            absolute = rule["start"], rule["end"]
        if can_verify and ("offset" in rule or "start" in rule):
            verified = True
        if "unverified" in rule and (rule["unverified"] or can_verify):
            verified = not rule["unverified"]

    if not verified:
        return None, "unverified"
    if type(count) is not int or count < 1:
        return None, "unknownPdfPageCount"
    if audited_count is not None:
        count = min(count, audited_count)
    if absolute is None:
        if type(start) is not int or type(end) is not int:
            return None, "missingSourcePages"
        if start < 1:
            return None, "invalidSourcePages"
        absolute = start + offset, end + offset
    start, end = absolute
    if not 1 <= start <= end <= count:
        return None, "outOfBounds"
    return (start, end), None


def enrich_item(
    original: dict, key: str, label: str, alias: str | None, primary: str,
    resources: list[str], selected: list[Article], page_map: dict,
    source_sha: str, audit_rule: dict, report: dict,
) -> dict:
    item = deepcopy(original)
    metadata = item.setdefault("metadata", {})
    issue_label = f"{key[:4]}年{label}"
    item["title"] = f"红旗 {issue_label}"
    metadata.update(year=int(key[:4]), issueLabel=issue_label)
    metadata.setdefault("publishedDate", None)
    pdf = next((asset for asset in item.get("assets", []) if asset.get("role") == "issue-pdf"), {})
    # The Canonical asset hash identifies the PDF from the alignment audit.
    if audit_rule.get("pdfSha256") != pdf.get("sha256"):
        audit_rule = {}

    content = item.setdefault("content", {})
    previous = item.setdefault("extensions", {}).get(NAMESPACE, {})
    old_articles = set(previous.get("articles", {}))
    articles = [entry for entry in content.get("articles", []) if entry["id"] not in old_articles]
    placements = [entry for entry in content.get("placements", []) if entry["articleId"] not in old_articles]
    referenced_pages = {entry["pageId"] for entry in placements}
    referenced_pages.update(annotation.get("targetId") for annotation in item.get("annotations", []))
    old_pages = set(previous.get("generatedPageIds", []))
    pages = [
        page for page in content.get("pages", [])
        if page["id"] not in old_pages or page["id"] in referenced_pages
    ]
    pages_by_order = {page["order"]: page["id"] for page in pages}
    page_ids = {page["id"] for page in pages}
    article_ids = {entry["id"] for entry in articles}
    next_article_order = max((entry["order"] for entry in articles), default=0) + 1
    placement_ids = {entry["id"] for entry in placements}
    last_page_order = defaultdict(int)
    for placement in placements:
        page_id = placement["pageId"]
        last_page_order[page_id] = max(last_page_order[page_id], placement["order"])

    generated_pages = old_pages & page_ids
    printed_starts = defaultdict(set)
    article_sources = {}
    item_rule = page_map.get("items", {}).get(key, {})
    selected.sort(key=lambda article: (
        article.row["pdf_page"] or 0, article.row["article_id"], article.row["resource_id"]
    ))
    for article in selected:
        row = article.row
        article_id = article.id
        if article_id in article_ids:
            raise ValueError(f"{key}: duplicate Canonical article ID {article_id}")
        article_ids.add(article_id)
        article_sources[article_id] = {
            **source_article(row), "aliases": [source_article(other) for other in article.aliases],
        }

        body = row["body"]
        start, end = row["pdf_page"], row["pdf_end_page"]
        reasons = []
        if not body.strip():
            reasons.append("emptyBody")
        if type(start) is int and type(end) is int and end < start:
            reasons.append("reversedSourcePages")
        entry = {
            "id": article_id,
            "order": next_article_order,
            "title": row["title"],
            "authors": [author.strip() for author in row["authors"].split("、") if author.strip()],
            "contentState": "missing" if reasons else "available",
            "body": {"format": "text", "value": body},
            "assetRefs": [],
        }
        printed_page = row["printed_page"]
        if type(printed_page) is int and printed_page > 0:
            entry["printedPage"] = printed_page
        articles.append(entry)
        next_article_order += 1
        report["generatedArticles"] += 1
        if reasons:
            report["missingArticles"].append({
                "itemKey": key, **article_summary(row), "reasons": reasons,
            })
            continue

        report["availableArticles"] += 1
        resource_rule = page_map.get("resources", {}).get(row["resource_id"], {})
        bounds, reason = mapped_pages(
            article, primary, item_rule, resource_rule, audit_rule, pdf,
        )
        if bounds is None:
            report["unplacedArticles"].append({
                "itemKey": key, **article_summary(row), "reason": reason,
            })
            continue

        report["placedArticles"] += 1
        start, end = bounds
        if "printedPage" in entry:
            printed_starts[start].add(entry["printedPage"])
        for order in range(start, end + 1):
            if order not in pages_by_order:
                page_id = f"page:{order:02d}"
                if page_id in page_ids:
                    raise ValueError(f"{key}: page ID {page_id} has a different order")
                pages_by_order[order] = page_id
                page_ids.add(page_id)
                generated_pages.add(page_id)
                pages.append({
                    "id": page_id, "order": order, "number": None,
                    "label": f"第{order}页", "title": None, "assetRefs": [],
                })
            page_id = pages_by_order[order]
            placement_id = f"placement:{row['article_id']}:{order}"
            if placement_id in placement_ids:
                raise ValueError(f"{key}: duplicate placement ID {placement_id}")
            placement_ids.add(placement_id)
            last_page_order[page_id] += 1
            placements.append({
                "id": placement_id, "pageId": page_id, "articleId": article_id,
                "order": last_page_order[page_id],
                "role": "complete" if start == end else "start" if order == start else "continue",
            })

    # SQLite printed pages describe article starts. Continuation pages and
    # pages with conflicting start numbers have no defensible printed number.
    for page in pages:
        if page["id"] in generated_pages:
            numbers = printed_starts[page["order"]]
            page["number"] = next(iter(numbers)) if len(numbers) == 1 else None

    content.update(
        schema="jojo-content/magazine/1", pages=sorted(pages, key=lambda page: page["order"]),
        articles=articles, placements=placements,
    )
    item.setdefault("availability", {})["text"] = (
        "available" if any(article.get("contentState") == "available" for article in articles) else "missing"
    )
    item.setdefault("provenance", {})[NAMESPACE] = {
        "source": SOURCE, "sourceFormat": "sqlite", "dataTag": DATA_TAG,
        "sourceSha256": source_sha, "sourceId": primary, "ocrDisclaimer": OCR_NOTICE,
        "importer": "tools/archive-pdf/import_hongqi_articles.py",
    }
    item["extensions"][NAMESPACE] = {
        "primaryResourceId": primary,
        "resourceAliases": sorted(set(resources) - {primary}),
        "issueAliases": [alias] if alias else [],
        "articles": article_sources,
        "generatedPageIds": sorted(generated_pages),
    }
    if item != original:
        item["revision"] = original.get("revision", 0) + 1
    return item


def json_bytes(value: dict, *, pretty: bool = False) -> bytes:
    options = {"indent": 2} if pretty else {"separators": (",", ":")}
    return (json.dumps(value, ensure_ascii=False, **options) + "\n").encode("utf-8")


def plan_import(
    db: sqlite3.Connection, root: Path, page_map: dict, policy: dict,
    source_sha: str, dry_run: bool,
) -> tuple[dict, dict[Path, bytes]]:
    verified_map = read_object(VERIFIED_PAGE_MAP)
    verified_items = verified_map["items"] if source_sha == verified_map["sqliteSha256"] else {}
    dataset = read_object(root / "dataset.json")
    if dataset.get("datasetId") != "hq" or dataset.get("type") != "magazine":
        raise ValueError(f"Not a Hongqi magazine dataset: {root}")
    original_dataset = deepcopy(dataset)
    entries = {}
    items = {}
    for entry in dataset["items"]:
        key = entry["itemKey"]
        if not ISSUE_KEY.fullmatch(key) or key in entries:
            raise ValueError(f"Invalid or duplicate Canonical item key: {key!r}")
        rel = item_path(key)
        if entry.get("path", rel.as_posix()) != rel.as_posix():
            raise ValueError(f"{key}: unexpected Canonical item path")
        with gzip.open(root / rel, "rt", encoding="utf-8") as stream:
            item = json.load(stream)
        if item.get("itemId") != f"hq:{key}" or item.get("type") != "magazine":
            raise ValueError(f"{key}: unexpected Canonical item identity")
        entries[key], items[key] = entry, item

    groups = defaultdict(list)
    for issue in db.execute("SELECT id, year, label, issue_order FROM issue ORDER BY id"):
        key, alias = issue_keys(issue)
        groups[key].append((issue, alias))
    report = {
        "source": SOURCE, "dataTag": DATA_TAG, "sourceSha256": source_sha,
        "dryRun": dry_run, "canonicalItems": len(items), "sourceIssues": len(groups),
        "sourceResources": sum(map(len, groups.values())),
        "sourceArticles": db.execute("SELECT COUNT(*) FROM article").fetchone()[0],
        "matchedIssues": 0, "unmatchedIssueCount": 0, "unmatchedArticleCount": 0,
        "unmatchedIssues": [], "combinedIssues": [], "collisions": [], "unresolvedCollisions": [],
        "missingArticles": [], "unplacedArticles": [],
        "generatedArticles": 0, "availableArticles": 0, "placedArticles": 0,
        "changedItems": [],
    }
    changes = {}
    seen_articles = 0
    for key, sources in sorted(groups.items()):
        issues = {issue["id"]: issue for issue, _alias in sources}
        aliases = {alias for _issue, alias in sources}
        if len(aliases) != 1 or any(alias in groups for alias in aliases):
            raise ValueError(f"{key}: ambiguous combined issue alias")
        alias = aliases.pop()
        if alias:
            report["combinedIssues"].append({
                "itemKey": key, "aliasItemKey": alias, "aliasExists": alias in entries,
            })
        rows = {
            rid: list(db.execute(
                """SELECT id, article_id, resource_id, title, authors, body,
                          pdf_page, pdf_end_page, printed_page
                   FROM article WHERE resource_id = ? ORDER BY article_id""",
                (rid,),
            ))
            for rid in issues
        }
        seen_articles += sum(map(len, rows.values()))
        if key not in items:
            unmatched = [article_summary(row) for resource in rows.values() for row in resource]
            report["unmatchedIssues"].append({
                "itemKey": key, "issueLabel": sources[0][0]["label"],
                "resourceIds": list(issues), "articles": unmatched,
            })
            report["unmatchedIssueCount"] += 1
            report["unmatchedArticleCount"] += len(unmatched)
            continue

        report["matchedIssues"] += 1
        primary, selected = select_articles(key, rows, policy.get(key), report)
        if primary is None:
            continue
        item = enrich_item(
            items[key], key, issues[primary]["label"], alias, primary, list(issues),
            selected, page_map, source_sha, verified_items.get(key, {}), report,
        )
        if item != items[key]:
            report["changedItems"].append(key)
            if not dry_run:
                changes[item_path(key)] = gzip.compress(json_bytes(item), mtime=0)
        entries[key].setdefault("availability", {})["text"] = item["availability"]["text"]

    if seen_articles != report["sourceArticles"]:
        raise ValueError("SQLite contains articles with no issue resource")
    report["deduplicatedArticles"] = sum(len(row["mergedArticles"]) for row in report["collisions"])
    report["excludedArticles"] = sum(len(row["excludedArticles"]) for row in report["collisions"])
    report["missingArticleCount"] = len(report["missingArticles"])
    report["unplacedArticleCount"] = len(report["unplacedArticles"])
    report["datasetChanged"] = dataset != original_dataset
    if report["datasetChanged"] and not dry_run:
        if "revision" in dataset:
            dataset["revision"] += 1
        changes[Path("dataset.json")] = json_bytes(dataset, pretty=True)
    return report, changes


def atomic_write(path: Path, value: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        temp_path = Path(temporary.name)
        try:
            temporary.write(value)
            temporary.close()
            temp_path.replace(path)
        finally:
            temp_path.unlink(missing_ok=True)


def write_canonical(source: Path, output: Path, changes: dict[Path, bytes]) -> None:
    if source == output:
        # Item files precede the availability index, so an interrupted run can
        # converge by reusing already-updated items.
        for path, data in changes.items():
            atomic_write(output / path, data)
    else:
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output.parent) as directory:
            staged = Path(directory) / "canonical"
            shutil.copytree(source, staged)
            for path, data in changes.items():
                atomic_write(staged / path, data)
            staged.rename(output)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sqlite", type=Path, required=True, help="release redflag.sqlite3 (read-only)")
    parser.add_argument("--expected-sha256", help="expected SHA-256 of the extracted SQLite file")
    parser.add_argument("--canonical-dir", type=Path, required=True, help="existing hq Canonical root")
    parser.add_argument("--output-dir", type=Path, help="Canonical output root (omit to only report)")
    parser.add_argument("--page-map", type=Path, help="JSON page-alignment overrides")
    parser.add_argument("--collision-policy", type=Path, help="JSON scan-selection overrides")
    parser.add_argument("--report", type=Path, help="report path outside Canonical (default: stdout)")
    parser.add_argument("--dry-run", action="store_true", help="validate without writing Canonical files")
    args = parser.parse_args(argv)

    try:
        source = args.canonical_dir.resolve()
        output = args.output_dir.resolve() if args.output_dir else None
        sqlite_path = args.sqlite.resolve()
        dry_run = args.dry_run or output is None
        if output and output != source and (output.is_relative_to(source) or source.is_relative_to(output)):
            raise ValueError("Canonical input and separate output directories must not overlap")
        if sqlite_path.is_relative_to(source) or (output and sqlite_path.is_relative_to(output)):
            raise ValueError("Keep the SQLite file outside the Canonical directories")
        if args.report:
            report_path = args.report.resolve()
            inputs = {path.resolve() for path in (args.sqlite, args.page_map, args.collision_policy) if path}
            inputs.add(VERIFIED_PAGE_MAP.resolve())
            if (report_path in inputs or report_path.is_relative_to(source)
                    or (output and report_path.is_relative_to(output))):
                raise ValueError("Write the report outside Canonical and away from input files")
        for suffix in ("-wal", "-journal"):
            if sqlite_path.with_name(sqlite_path.name + suffix).exists():
                raise ValueError("Use a standalone SQLite release file without journal sidecars")
        source_sha = sha256_file(sqlite_path)
        if args.expected_sha256 and source_sha != args.expected_sha256.lower():
            raise ValueError(f"SQLite SHA-256 mismatch: expected {args.expected_sha256}, got {source_sha}")

        root = output if output and output.is_dir() and any(output.iterdir()) else source
        page_map = read_page_map(args.page_map)
        policy = read_collision_policy(args.collision_policy)
        with closing(sqlite3.connect(sqlite_path.as_uri() + "?mode=ro", uri=True)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            report, changes = plan_import(db, root, page_map, policy, source_sha, dry_run)
        if report["unresolvedCollisions"]:
            report["canonicalWritten"] = False
        else:
            if not dry_run:
                write_canonical(root, output, changes)
            report["canonicalWritten"] = not dry_run and (root != output or bool(changes))
        data = json_bytes(report, pretty=True)
        if args.report:
            atomic_write(args.report, data)
        else:
            print(data.decode("utf-8"), end="")
        return 2 if report["unresolvedCollisions"] else 0
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as exc:
        parser.exit(2, f"{parser.prog}: {exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
