"""Synchronize JOJO Canonical content from Hugging Face into Elasticsearch.

The indexed business document is intentionally small and shared by books,
newspapers, magazines, and current news::

    type, datasetId, itemId, title, content, date, issueYear, source, metadata

``@timestamp`` is added only because Tencent ES Serverless stores the target as
a data stream.  ``metadata`` is stored but disabled in the mapping, so
type-specific navigation data cannot create an unbounded mapping.

All writes use ``_create`` with a stable logical ID.  Re-running a sync is
idempotent; if an existing ID has different content, the sync stops and asks
the operator to use the audited append-only repair workflow.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date as calendar_date, datetime, timezone
import gzip
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
from typing import Any, Callable, Iterable, Iterator, Sequence

from es_repair import BOOK_POLICY_METADATA_FIELDS, KibanaConsoleClient, _load_root_env, repair_config


DEFAULT_HF_REPO = "luoxiaozhuang/jojokanbao-dataset"
DEFAULT_DOCUMENT_TYPES = ("book", "newspaper", "news")
DOCUMENT_TYPES = (*DEFAULT_DOCUMENT_TYPES, "magazine")
BUSINESS_FIELDS = (
    "type", "datasetId", "itemId", "title", "content", "date", "issueYear", "source", "metadata",
)
MAPPING_PATH = Path(__file__).with_name("es_mapping.json")
UNIFIED_MAPPING: dict[str, Any] = json.loads(MAPPING_PATH.read_text(encoding="utf-8"))


class _PlainTextParser(HTMLParser):
    BLOCKS = {
        "address", "article", "aside", "blockquote", "br", "div", "figcaption",
        "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header",
        "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table",
        "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden = 0

    def handle_starttag(self, tag: str, _attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript"}:
            self.hidden += 1
        elif not self.hidden and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript"} and self.hidden:
            self.hidden -= 1
        elif not self.hidden and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)


def plain_text(value: Any, body_format: str = "text") -> str:
    text = str(value or "")
    if body_format == "html":
        parser = _PlainTextParser()
        parser.feed(text)
        parser.close()
        text = "".join(parser.parts)
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line).strip()


def _required(value: Any, field: str) -> str:
    result = str(value or "").strip()
    if not result:
        raise ValueError(f"ES 文档缺少 {field}")
    return result


def _optional_date(value: Any) -> str | None:
    result = str(value or "").strip()
    if not result:
        return None
    candidate = result[:10]
    try:
        datetime.strptime(candidate, "%Y-%m-%d")
    except ValueError as exc:
        raise ValueError(f"ES 文档日期无效：{result}") from exc
    return result


def _json_value(value: Any) -> Any:
    # Round-trip once so callers cannot pass Path, datetime, or another value
    # that would fail much later inside a bulk request.
    return json.loads(json.dumps(value, ensure_ascii=False))


def unified_document(
    *,
    document_type: str,
    dataset_id: Any,
    item_id: Any,
    title: Any,
    content: Any,
    source: Any,
    metadata: dict[str, Any],
    date: Any = None,
    issue_year: int | None = None,
    timestamp: str | None = None,
) -> dict[str, Any]:
    if document_type not in DOCUMENT_TYPES:
        raise ValueError(f"不支持的 ES 文档类型：{document_type}")
    clean_date = _optional_date(date)
    result = {
        "@timestamp": timestamp or clean_date or datetime.now(timezone.utc).isoformat(),
        "type": document_type,
        "datasetId": _required(dataset_id, "datasetId"),
        "itemId": _required(item_id, "itemId"),
        "title": _required(title, "title"),
        "content": _required(content, "content"),
        "source": _required(source, "source"),
        "metadata": _json_value(metadata),
    }
    if clean_date:
        result["date"] = clean_date
    if issue_year is not None:
        result["issueYear"] = issue_year
    return result


def stable_document_id(document_type: str, *identity: Any) -> str:
    canonical = json.dumps(
        [document_type, *(str(value) for value in identity)],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:40]
    return f"jojo-{document_type}-{digest}"


@dataclass(frozen=True)
class IndexedDocument:
    document_id: str
    document: dict[str, Any]


def book_documents(
    collection: dict[str, Any],
    item: dict[str, Any],
    *,
    canonical_object: str,
) -> Iterator[IndexedDocument]:
    if item.get("publicationStatus") == "draft" or collection.get("publicationStatus") == "draft":
        return
    dataset_id = _required(item.get("datasetId") or collection.get("datasetId"), "datasetId")
    item_id = _required(item.get("itemId"), "itemId")
    item_title = _required(item.get("title") or collection.get("title"), "itemTitle")
    collection_title = _required(collection.get("title") or item_title, "collectionTitle")
    item_metadata = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
    published_date = item_metadata.get("publishedDate")
    chapters = ((item.get("content") or {}).get("chapters") or [])
    for position, chapter in enumerate(chapters, start=1):
        if not isinstance(chapter, dict):
            continue
        chapter_id = _required(chapter.get("id"), "chapterId")
        body = chapter.get("body") if isinstance(chapter.get("body"), dict) else {}
        content = plain_text(body.get("value"), str(body.get("format") or "text"))
        if not content:
            continue
        metadata = {
            "itemTitle": item_title,
            "chapterId": chapter_id,
            "chapterOrder": int(chapter.get("order") or position),
            "authors": item_metadata.get("authors") or [],
            "publisher": item_metadata.get("publisher"),
            "language": item.get("language") or collection.get("language"),
            "canonicalObject": canonical_object,
        }
        yield IndexedDocument(
            stable_document_id("book", dataset_id, item_id, chapter_id),
            unified_document(
                document_type="book",
                dataset_id=dataset_id,
                item_id=item_id,
                title=chapter.get("title") or item_title,
                content=content,
                date=published_date,
                source=collection_title,
                metadata=metadata,
            ),
        )


def _magazine_content(item: dict[str, Any]) -> dict[str, Any] | None:
    content = item.get("content")
    if (
        item.get("formatVersion") == "jojo-item/1"
        and item.get("type") == "magazine"
        and isinstance(content, dict)
        and content.get("schema") == "jojo-content/magazine/1"
    ):
        return content
    return None


def _magazine_date(value: Any) -> str | None:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        return None
    try:
        return calendar_date.fromisoformat(value).isoformat()
    except ValueError:
        return None


def _magazine_article_pages(content: dict[str, Any]) -> dict[str, tuple[int, dict[str, Any]]]:
    pages = {
        page["id"]: page for page in content.get("pages") or []
        if isinstance(page, dict) and isinstance(page.get("id"), str)
        and type(page.get("order")) is int and page["order"] > 0
    }
    starts: dict[str, tuple[int, dict[str, Any]]] = {}
    for placement in content.get("placements") or []:
        if not isinstance(placement, dict):
            continue
        article_id = placement.get("articleId")
        page_id = placement.get("pageId")
        role = placement.get("role")
        if not isinstance(article_id, str) or not isinstance(page_id, str):
            continue
        page = pages.get(page_id)
        if page is None or role not in ("complete", "start", "continue"):
            continue
        priority = int(role == "continue")
        previous = starts.get(article_id)
        if previous is None or (priority, page["order"]) < (previous[0], previous[1]["order"]):
            starts[article_id] = priority, page
    return starts


def _hongqi_archive(record: dict[str, Any]) -> dict[str, Any]:
    extensions = record.get("extensions")
    archive = extensions.get("hongqiArchive") if isinstance(extensions, dict) else None
    return archive if isinstance(archive, dict) else {}


def _printed_page(value: Any) -> int | None:
    return value if type(value) is int and value > 0 else None


def _magazine_page_sources(item: dict[str, Any]) -> tuple[dict[str, int], set[str]]:
    archive = _hongqi_archive(item)
    sources = archive.get("articles")
    if not isinstance(sources, dict):
        sources = {}
    printed_pages = {}
    for article_id, source in sources.items():
        if isinstance(source, dict) and (page := _printed_page(source.get("printedPage"))) is not None:
            printed_pages[article_id] = page
    return printed_pages, set(archive.get("generatedPageIds") or [])


def magazine_documents(
    dataset: dict[str, Any],
    item: dict[str, Any],
    *,
    canonical_object: str,
) -> Iterator[IndexedDocument]:
    issue_content = _magazine_content(item)
    if issue_content is None or not issue_content.get("articles"):
        return
    dataset_id = _required(item.get("datasetId") or dataset.get("datasetId"), "datasetId")
    item_id = _required(item.get("itemId"), "itemId")
    item_title = str(item.get("title") or "").strip()
    publication_title = str(dataset.get("title") or "").strip()
    source = publication_title or item_title or dataset_id
    item_metadata = item.get("metadata") or {}
    issue_label = str(item_metadata.get("issueLabel") or "").strip()
    if issue_label and issue_label not in item_title:
        if publication_title and not issue_label.startswith(publication_title):
            issue_label = f"{publication_title} {issue_label}"
        item_title = issue_label
    published_date = _magazine_date(item_metadata.get("publishedDate"))
    year = item_metadata.get("year")
    issue_year = year if type(year) is int and 1 <= year <= 9999 else None
    article_pages = _magazine_article_pages(issue_content)
    imported_pages, generated_page_ids = _magazine_page_sources(item)
    articles = [
        article for article in issue_content["articles"]
        if isinstance(article, dict) and article.get("contentState") == "available"
    ]
    printed_pages = {}
    printed_starts: dict[str, set[int]] = {}
    for article in articles:
        article_id = article.get("id")
        if not isinstance(article_id, str):
            continue
        number = (
            _printed_page(article.get("printedPage"))
            or _printed_page(_hongqi_archive(article).get("printedPage"))
            or imported_pages.get(article_id)
        )
        if number is not None:
            printed_pages[article_id] = number
            placement = article_pages.get(article_id)
            if placement is not None:
                priority, page = placement
                if priority == 0:
                    printed_starts.setdefault(page["id"], set()).add(number)

    for article in articles:
        body = article.get("body") if isinstance(article.get("body"), dict) else {}
        content = plain_text(body.get("value"), str(body.get("format") or "text"))
        if not content:
            continue
        article_id = _required(article.get("id"), "articleId")
        metadata = {
            "articleId": article_id,
            "itemTitle": item_title or item_id,
            "canonicalObject": canonical_object,
        }
        if article.get("authors"):
            metadata["authors"] = article["authors"]
        printed_page = printed_pages.get(article_id)
        if article_id in article_pages:
            _, page = article_pages[article_id]
            metadata["page"] = page["order"]
            if printed_page is None:
                number = _printed_page(page.get("number"))
                # Older generated pages copied their physical order into number.
                # An equal printed number needs corroboration from an article start.
                if (
                    page["id"] not in generated_page_ids
                    or number != page["order"]
                    or printed_starts.get(page["id"]) == {number}
                ):
                    printed_page = number
        if printed_page is not None:
            metadata["printedPage"] = printed_page
        yield IndexedDocument(
            stable_document_id("magazine", dataset_id, item_id, article_id),
            unified_document(
                document_type="magazine",
                dataset_id=dataset_id,
                item_id=item_id,
                title=article.get("title"),
                content=content,
                date=published_date,
                issue_year=issue_year,
                source=source,
                metadata=metadata,
            ),
        )


def newspaper_document(
    row: dict[str, Any],
    *,
    publication_id: str,
    publication_title: str,
    canonical_object: str,
) -> IndexedDocument | None:
    # The first HF newspaper publication used three additional states before
    # the canonical available/missing/rejected contract was finalized.  They
    # all carry an intentional non-empty body and remain valid read-only rows.
    if str(row.get("status") or "") not in {
        "available", "repaired", "image", "image-placeholder",
    }:
        return None
    # jojo-newspaper-article-row/1 stores the canonical article text in
    # ``body``.  Keep ``content`` as a fallback for older imported rows that
    # predate that contract.
    content = plain_text(row.get("body") or row.get("content"))
    if not content:
        return None
    date = _required(row.get("date"), "date")
    page = int(row.get("page") or 0)
    ordinal = int(row.get("ordinal") or 0)
    return IndexedDocument(
        stable_document_id("newspaper", publication_id, date, page, ordinal),
        unified_document(
            document_type="newspaper",
            dataset_id=publication_id,
            item_id=f"{publication_id}:{date}",
            title=row.get("title"),
            content=content,
            date=date,
            source=publication_title,
            metadata={
                "page": page,
                "ordinal": ordinal,
                "pdf": row.get("pdf"),
                "canonicalObject": canonical_object,
            },
        ),
    )


def news_document(article: dict[str, Any], *, canonical_object: str) -> IndexedDocument | None:
    if str(article.get("contentStatus") or "") != "full":
        return None
    body = article.get("body") if isinstance(article.get("body"), dict) else {}
    content = plain_text(body.get("value"), str(body.get("format") or "text"))
    if not content:
        return None
    source = article.get("source") if isinstance(article.get("source"), dict) else {}
    source_id = _required(source.get("id"), "source.id")
    article_id = _required(article.get("articleId"), "articleId")
    published_at = _required(article.get("publishedAt"), "publishedAt")
    return IndexedDocument(
        stable_document_id("news", source_id, article_id),
        unified_document(
            document_type="news",
            dataset_id=source_id,
            item_id=article_id,
            title=article.get("title"),
            content=content,
            date=published_at,
            source=source.get("name") or source_id,
            metadata={
                "url": article.get("canonicalUrl"),
                "authors": article.get("authors") or [],
                "language": article.get("language"),
                "updatedAt": article.get("updatedAt"),
                "publisherCategories": article.get("publisherCategories") or [],
                "publisherSections": article.get("publisherSections") or [],
                "canonicalObject": canonical_object,
            },
        ),
    )


def latest_news_references(
    date_indexes: Iterable[tuple[str, dict[str, Any]]],
) -> list[dict[str, Any]]:
    """Select one current Canonical object for each logical news article."""
    selected: dict[str, tuple[tuple[str, str, str], dict[str, Any]]] = {}
    for date_path, date_index in date_indexes:
        index_updated_at = str(date_index.get("updatedAt") or "")
        for reference in date_index.get("articles") or []:
            if not isinstance(reference, dict):
                continue
            article_id = str(reference.get("articleId") or "").strip()
            object_path = str(reference.get("object") or "").strip()
            if not article_id or not object_path:
                continue
            rank = (
                str(reference.get("publishedAt") or ""),
                index_updated_at,
                object_path,
            )
            previous = selected.get(article_id)
            if previous is None or rank > previous[0]:
                selected[article_id] = (rank, {**reference, "dateIndexObject": date_path})
    return [
        value[1]
        for _article_id, value in sorted(
            selected.items(),
            key=lambda item: (item[1][0][0], item[0]),
        )
    ]


class HuggingFaceCanonical:
    def __init__(
        self,
        repo_id: str,
        *,
        revision: str = "main",
        token: str | None = None,
        download_workers: int = 8,
    ):
        from huggingface_hub import HfApi

        self.repo_id = repo_id
        self.revision = revision
        self.token = token
        self.download_workers = max(1, min(download_workers, 16))
        self.api = HfApi(token=token)

    def revision_sha(self) -> str:
        return str(self.api.repo_info(
            repo_id=self.repo_id,
            repo_type="dataset",
            revision=self.revision,
        ).sha)

    def _download(self, path: str) -> Path:
        from huggingface_hub import hf_hub_download

        return Path(hf_hub_download(
            repo_id=self.repo_id,
            repo_type="dataset",
            filename=path,
            revision=self.revision,
            token=self.token,
        ))

    def json(self, path: str) -> dict[str, Any]:
        return json.loads(self._download(path).read_text(encoding="utf-8"))

    def json_gz(self, path: str) -> dict[str, Any]:
        with gzip.open(self._download(path), "rt", encoding="utf-8") as stream:
            return json.load(stream)

    def jsonl_gz(self, path: str) -> Iterator[dict[str, Any]]:
        with gzip.open(self._download(path), "rt", encoding="utf-8") as stream:
            for line in stream:
                if line.strip():
                    yield json.loads(line)

    def _tree(self, path: str, *, recursive: bool) -> list[Any]:
        from huggingface_hub.errors import EntryNotFoundError

        try:
            return list(self.api.list_repo_tree(
                repo_id=self.repo_id,
                repo_type="dataset",
                revision=self.revision,
                path_in_repo=path,
                recursive=recursive,
                expand=False,
            ))
        except EntryNotFoundError:
            return []

    def files(self, path: str, *, recursive: bool = True) -> list[str]:
        rows = self._tree(path, recursive=recursive)
        return sorted(
            str(row.path)
            for row in rows
            if getattr(row, "size", None) is not None
        )

    def directories(self, path: str) -> list[str]:
        return sorted(
            str(row.path)
            for row in self._tree(path, recursive=False)
            if getattr(row, "size", None) is None
        )

    def iter_books(self) -> Iterator[IndexedDocument]:
        catalog = self.json("books/catalog.json")
        for collection in catalog.get("collections") or []:
            for item_ref in collection.get("items") or []:
                object_path = f"books/{item_ref['downloadPath']}"
                item = self.json_gz(object_path)
                yield from book_documents(collection, item, canonical_object=object_path)

    def iter_newspapers(self, publications: set[str] | None = None) -> Iterator[IndexedDocument]:
        dataset_paths = [f"{path}/dataset.json" for path in self.directories("newspapers")]
        for dataset_path in dataset_paths:
            publication_id = dataset_path.split("/")[1]
            if publications and publication_id not in publications:
                continue
            dataset = self.json(dataset_path)
            if dataset.get("type") == "magazine":
                continue
            title = str(dataset.get("title") or publication_id)
            article_root = f"newspapers/{publication_id}/data/articles"
            for object_path in (
                path for path in self.files(article_root) if path.endswith(".jsonl.gz")
            ):
                for row in self.jsonl_gz(object_path):
                    result = newspaper_document(
                        row,
                        publication_id=publication_id,
                        publication_title=title,
                        canonical_object=object_path,
                    )
                    if result:
                        yield result

    def iter_magazines(self, publications: set[str] | None = None) -> Iterator[IndexedDocument]:
        seen: dict[tuple[str, str], tuple[str, bytes]] = {}
        # Prefer the canonical location when both roots carry the same issue.
        for root in ("magazines", "newspapers"):
            for dataset_root in self.directories(root):
                if publications and Path(dataset_root).name not in publications:
                    continue
                dataset = self.json(f"{dataset_root}/dataset.json")
                if dataset.get("type") != "magazine":
                    continue
                if "items" in dataset:
                    paths = {
                        f"{dataset_root}/{reference['path']}"
                        for reference in dataset["items"]
                    }
                else:
                    # The v1 dataset contract also supports an itemPath template.
                    paths = {
                        path for path in self.files(f"{dataset_root}/items")
                        if path.endswith(".json.gz")
                    }
                for object_path in sorted(paths):
                    item = self.json_gz(object_path)
                    content = _magazine_content(item)
                    if content is None:
                        continue
                    identity = (
                        _required(item.get("datasetId") or dataset.get("datasetId"), "datasetId"),
                        _required(item.get("itemId"), "itemId"),
                    )
                    metadata = item.get("metadata") or {}
                    printed_pages, generated_page_ids = _magazine_page_sources(item)
                    fingerprint = hashlib.sha256(json.dumps(
                        [
                            item.get("title"), metadata.get("issueLabel"), metadata.get("publishedDate"),
                            metadata.get("year"), content, printed_pages, sorted(generated_page_ids),
                        ],
                        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                    ).encode("utf-8")).digest()
                    previous = seen.get(identity)
                    if previous is not None:
                        previous_path, previous_fingerprint = previous
                        if fingerprint != previous_fingerprint:
                            raise ValueError(f"杂志期内容冲突：{identity[1]}（{previous_path} 与 {object_path}）")
                        continue
                    seen[identity] = object_path, fingerprint
                    yield from magazine_documents(dataset, item, canonical_object=object_path)

    def iter_news(
        self,
        sources: set[str] | None = None,
        *,
        since: str | None = None,
        until: str | None = None,
    ) -> Iterator[IndexedDocument]:
        from huggingface_hub.errors import EntryNotFoundError

        dataset_paths = [f"{path}/dataset.json" for path in self.directories("canonical")]
        for dataset_path in dataset_paths:
            try:
                dataset = self.json(dataset_path)
            except EntryNotFoundError:
                # Root-level folders such as canonical/runs are not source
                # datasets.
                continue
            if dataset.get("formatVersion") != "jojo-news-dataset/2":
                continue
            source_id = _required(dataset.get("sourceId"), "sourceId")
            if sources and source_id not in sources:
                continue
            date_root = f"canonical/{source_id}/dates"
            date_indexes: list[tuple[str, dict[str, Any]]] = []
            for date_path in (
                path for path in self.files(date_root) if path.endswith(".json.gz")
            ):
                issue_date = Path(date_path).name[:10]
                if since and issue_date < since:
                    continue
                if until and issue_date > until:
                    continue
                date_indexes.append((date_path, self.json_gz(date_path)))
            references = latest_news_references(date_indexes)

            def load(reference: dict[str, Any]) -> tuple[str, dict[str, Any]]:
                object_path = str(reference["object"])
                return object_path, self.json_gz(object_path)

            with ThreadPoolExecutor(max_workers=self.download_workers) as executor:
                for object_path, article in executor.map(load, references):
                    result = news_document(article, canonical_object=object_path)
                    if result:
                        yield result


def _backing_index_sort_key(name: str) -> tuple[int, str]:
    match = re.fullmatch(r"\.ds-.+-(\d+)", name)
    return (int(match.group(1)) if match else -1, name)


def _mapping_definition(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    candidates = [
        (name, value["mappings"])
        for name, value in payload.items()
        if isinstance(value, dict) and isinstance(value.get("mappings"), dict)
    ]
    if candidates:
        # Data streams return all backing indices in arbitrary order; only the
        # newest rolled-over write index receives additive mapping updates.
        return max(candidates, key=lambda item: _backing_index_sort_key(item[0]))[1]
    mappings = payload.get("mappings")
    return mappings if isinstance(mappings, dict) else {}


def _mapping_errors(mapping: dict[str, Any], *, require_issue_year: bool) -> list[str]:
    errors: list[str] = []
    schema = (mapping.get("_meta") or {}).get("jojoSchema")
    expected_schema = UNIFIED_MAPPING["_meta"]["jojoSchema"]
    if schema != expected_schema:
        errors.append(f"_meta.jojoSchema 应为 {expected_schema}，当前为 {schema or '未设置'}")
    if mapping.get("dynamic") != "strict":
        errors.append(f"dynamic 必须是 strict，当前为 {mapping.get('dynamic', '未设置')}")
    expected = UNIFIED_MAPPING["properties"]
    existing = mapping.get("properties") if isinstance(mapping.get("properties"), dict) else {}
    missing = set(expected) - set(existing)
    if not require_issue_year:
        missing.discard("issueYear")
    extra = sorted(set(existing) - set(expected))
    if missing:
        errors.append("缺少字段：" + ", ".join(sorted(missing)))
    if extra:
        errors.append("存在旧格式字段：" + ", ".join(extra))
    for name, definition in expected.items():
        actual = existing.get(name)
        if not isinstance(actual, dict):
            continue
        if actual.get("type") != definition.get("type"):
            errors.append(
                f"{name}.type 应为 {definition.get('type')}，当前为 {actual.get('type')}"
            )
        if name == "metadata" and actual.get("enabled") is not False:
            errors.append("metadata.enabled 必须是 false")
    return errors


def ensure_unified_mapping(
    client: KibanaConsoleClient, index: str, *, require_issue_year: bool = False,
) -> dict[str, Any]:
    status, payload = client.request("GET", f"{index}/_mapping")
    if status >= 400:
        raise RuntimeError(
            f"读取 ES mapping 失败：{payload}。请先按 {MAPPING_PATH.name} 创建空索引"
        )
    mapping = _mapping_definition(payload)
    errors = _mapping_errors(mapping, require_issue_year=require_issue_year)
    if errors:
        raise ValueError(
            f"索引 {index} 不是干净的 JOJO Search 索引，已拒绝写入：" + "；".join(errors)
        )
    return {
        "valid": True,
        "schema": UNIFIED_MAPPING["_meta"]["jojoSchema"],
        "fields": sorted(mapping["properties"]),
    }


def _same_business_document(left: dict[str, Any], right: dict[str, Any]) -> bool:
    if any(left.get(field) != right.get(field) for field in BUSINESS_FIELDS if field != "metadata"):
        return False
    left_metadata, right_metadata = left.get("metadata"), right.get("metadata")
    if left.get("type") == "book" and isinstance(left_metadata, dict) and isinstance(right_metadata, dict):
        # Older book documents included mutable catalog settings. Ignore only
        # those fields; content and all other metadata still require a repair.
        left_metadata, right_metadata = (
            {key: value for key, value in metadata.items() if key not in BOOK_POLICY_METADATA_FIELDS}
            for metadata in (left_metadata, right_metadata)
        )
    return left_metadata == right_metadata


@dataclass
class SyncResult:
    created: int = 0
    unchanged: int = 0
    conflicts: int = 0
    failed: int = 0
    examined: int = 0
    conflict_ids: list[str] | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "examined": self.examined,
            "created": self.created,
            "unchanged": self.unchanged,
            "conflicts": self.conflicts,
            "failed": self.failed,
            "conflictIds": self.conflict_ids or [],
        }


class AppendOnlySync:
    def __init__(
        self,
        client: KibanaConsoleClient,
        index: str,
        *,
        batch_size: int = 250,
        max_batch_bytes: int = 5 * 1024 * 1024,
        revision_heads: dict[str, str | None] | None = None,
    ):
        if revision_heads is None:
            from es_migrations import active_revision_heads

            revision_heads = active_revision_heads(index)
        self.client = client
        self.index = index
        self.batch_size = max(1, min(batch_size, 500))
        self.max_batch_bytes = max(1024, max_batch_bytes)
        self.revision_heads = revision_heads

    def _existing(self, document_ids: list[str]) -> dict[str, dict[str, Any]]:
        if not document_ids:
            return {}
        status, payload = self.client.request("POST", f"{self.index}/_search", {
            "size": len(document_ids),
            "track_total_hits": False,
            "query": {"ids": {"values": document_ids}},
        })
        if status >= 400:
            raise RuntimeError(f"查询既有 ES 文档失败：{payload}")
        return {
            str(hit.get("_id")): hit.get("_source") or {}
            for hit in ((payload.get("hits") or {}).get("hits") or [])
        }

    def _batch(self, rows: Sequence[IndexedDocument], result: SyncResult) -> None:
        direct_rows: list[IndexedDocument] = []
        revised_rows: list[tuple[IndexedDocument, str]] = []
        for row in rows:
            active_id = self.revision_heads.get(row.document_id, row.document_id)
            if active_id is None:
                # An applied deletion remains authoritative until an operator
                # explicitly restores it with another migration.
                result.unchanged += 1
            elif active_id != row.document_id:
                revised_rows.append((row, active_id))
            else:
                direct_rows.append(row)

        active_documents = self._existing([active_id for _row, active_id in revised_rows])
        for row, active_id in revised_rows:
            existing = active_documents.get(active_id)
            if existing is None:
                result.failed += 1
                if result.conflict_ids is None:
                    result.conflict_ids = []
                if len(result.conflict_ids) < 20:
                    result.conflict_ids.append(active_id)
            elif _same_business_document(existing, row.document):
                result.unchanged += 1
            else:
                # Report the active repair ID so the next repair supersedes
                # the current version instead of branching from the base ID.
                result.conflicts += 1
                if result.conflict_ids is None:
                    result.conflict_ids = []
                if len(result.conflict_ids) < 20:
                    result.conflict_ids.append(active_id)

        if not direct_rows:
            return
        # Tencent ES Serverless runs this index in append-only mode. Unlike a
        # regular Elasticsearch index, it can accept another ``_create`` with
        # the same caller-supplied ``_id`` instead of returning 409. Always
        # resolve existing IDs before bulk creation so a resumed sync remains
        # idempotent on the real target, not only on standard Elasticsearch.
        existing_direct = self._existing([row.document_id for row in direct_rows])
        rows_to_create: list[IndexedDocument] = []
        for row in direct_rows:
            existing = existing_direct.get(row.document_id)
            if existing is None:
                rows_to_create.append(row)
            elif _same_business_document(existing, row.document):
                result.unchanged += 1
            else:
                result.conflicts += 1
                if result.conflict_ids is None:
                    result.conflict_ids = []
                if len(result.conflict_ids) < 20:
                    result.conflict_ids.append(row.document_id)

        if not rows_to_create:
            return
        lines: list[str] = []
        for row in rows_to_create:
            lines.append(json.dumps({
                "create": {"_index": self.index, "_id": row.document_id}
            }, ensure_ascii=False, separators=(",", ":")))
            lines.append(json.dumps(row.document, ensure_ascii=False, separators=(",", ":")))
        status, payload = self.client.request_raw("POST", "_bulk", "\n".join(lines) + "\n")
        if status >= 400:
            raise RuntimeError(f"ES bulk 请求失败：{payload}")
        items = payload.get("items") or []
        if len(items) != len(rows_to_create):
            raise RuntimeError("ES bulk 返回数量与请求不一致")
        existing_rows: list[IndexedDocument] = []
        for row, item in zip(rows_to_create, items, strict=True):
            detail = item.get("create") or {}
            item_status = int(detail.get("status") or 0)
            if item_status in {200, 201}:
                result.created += 1
            elif item_status == 409:
                existing_rows.append(row)
            else:
                result.failed += 1
                if result.conflict_ids is None:
                    result.conflict_ids = []
                if len(result.conflict_ids) < 20:
                    result.conflict_ids.append(row.document_id)
        existing = self._existing([row.document_id for row in existing_rows])
        for row in existing_rows:
            if _same_business_document(existing.get(row.document_id, {}), row.document):
                result.unchanged += 1
            else:
                result.conflicts += 1
                if result.conflict_ids is None:
                    result.conflict_ids = []
                if len(result.conflict_ids) < 20:
                    result.conflict_ids.append(row.document_id)

    def run(
        self,
        documents: Iterable[IndexedDocument],
        *,
        on_progress: Callable[[SyncResult], None] | None = None,
    ) -> SyncResult:
        result = SyncResult(conflict_ids=[])
        batch: list[IndexedDocument] = []
        batch_bytes = 0
        for row in documents:
            row_bytes = len(json.dumps(
                row.document,
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")) + len(row.document_id) + 100
            if batch and (
                len(batch) >= self.batch_size
                or batch_bytes + row_bytes > self.max_batch_bytes
            ):
                self._batch(batch, result)
                batch = []
                batch_bytes = 0
                if on_progress:
                    on_progress(result)
            batch.append(row)
            batch_bytes += row_bytes
            result.examined += 1
        if batch:
            self._batch(batch, result)
            if on_progress:
                on_progress(result)
        return result


def _limited(rows: Iterable[IndexedDocument], limit: int | None) -> Iterator[IndexedDocument]:
    for position, row in enumerate(rows):
        if limit is not None and position >= limit:
            break
        yield row


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("--repo", default=os.getenv("ES_SYNC_HF_REPO", DEFAULT_HF_REPO))
    result.add_argument("--revision", default="main")
    result.add_argument("--index", default=os.getenv("ES_SYNC_INDEX", "").strip())
    result.add_argument("--types", nargs="+", choices=DOCUMENT_TYPES, default=list(DEFAULT_DOCUMENT_TYPES))
    result.add_argument("--publication", action="append", dest="publications")
    result.add_argument("--news-source", action="append", dest="news_sources")
    result.add_argument("--since")
    result.add_argument("--until")
    result.add_argument("--limit-per-type", type=int)
    result.add_argument("--batch-size", type=int, default=250)
    result.add_argument("--max-batch-mb", type=int, default=5)
    result.add_argument("--download-workers", type=int, default=8)
    result.add_argument("--dry-run", action="store_true")
    result.add_argument("--print-mapping", action="store_true")
    return result


def main(argv: Sequence[str] | None = None) -> int:
    argument_parser = parser()
    args = argument_parser.parse_args(argv)
    if args.print_mapping:
        print(json.dumps(UNIFIED_MAPPING, ensure_ascii=False, indent=2))
        return 0
    if not args.dry_run and not args.index:
        argument_parser.error("写入 ES 时必须显式传 --index 或配置 ES_SYNC_INDEX")
    source = HuggingFaceCanonical(
        args.repo,
        revision=args.revision,
        token=os.getenv("HF_TOKEN") or None,
        download_workers=args.download_workers,
    )
    source_sha = source.revision_sha()
    source.revision = source_sha
    iterators: list[tuple[str, Iterable[IndexedDocument]]] = []
    selected = set(args.types)
    if "book" in selected:
        iterators.append(("book", source.iter_books()))
    if "newspaper" in selected:
        iterators.append(("newspaper", source.iter_newspapers(
            set(args.publications) if args.publications else None,
        )))
    if "magazine" in selected:
        iterators.append(("magazine", source.iter_magazines(
            set(args.publications) if args.publications else None,
        )))
    if "news" in selected:
        iterators.append(("news", source.iter_news(
            set(args.news_sources) if args.news_sources else None,
            since=args.since,
            until=args.until,
        )))

    print(json.dumps({
        "repo": args.repo,
        "revision": source_sha,
        "index": args.index or None,
        "types": args.types,
        "dryRun": args.dry_run,
    }, ensure_ascii=False))

    if args.dry_run:
        counts: dict[str, int] = {}
        for name, rows in iterators:
            sample = list(_limited(rows, args.limit_per_type))
            counts[name] = len(sample)
            for row in sample[:3]:
                print(json.dumps({"_id": row.document_id, "_source": row.document}, ensure_ascii=False))
        print(json.dumps({"counts": counts}, ensure_ascii=False))
        return 0

    _load_root_env()
    config = repair_config()
    config["index"] = args.index
    client = KibanaConsoleClient(config)
    mapping = ensure_unified_mapping(client, args.index, require_issue_year="magazine" in selected)
    print(json.dumps({"mapping": mapping}, ensure_ascii=False))
    combined = (
        row
        for _name, rows in iterators
        for row in _limited(rows, args.limit_per_type)
    )
    sync = AppendOnlySync(
        client,
        args.index,
        batch_size=args.batch_size,
        max_batch_bytes=max(1, args.max_batch_mb) * 1024 * 1024,
    )
    result = sync.run(
        combined,
        on_progress=lambda current: print(json.dumps(current.as_dict(), ensure_ascii=False)),
    )
    print(json.dumps({"result": result.as_dict()}, ensure_ascii=False))
    return 2 if result.conflicts or result.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
