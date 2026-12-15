from copy import deepcopy
import gzip
import io
import json
from pathlib import Path
import sys
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from es_sync import (
    AppendOnlySync,
    HuggingFaceCanonical,
    IndexedDocument,
    UNIFIED_MAPPING,
    book_documents,
    ensure_unified_mapping,
    latest_news_references,
    magazine_documents,
    main,
    news_document,
    newspaper_document,
    plain_text,
    stable_document_id,
)


class UnifiedDocumentTest(unittest.TestCase):
    def test_html_is_reduced_to_searchable_plain_text(self):
        self.assertEqual(
            plain_text("<h1>标题</h1><p>第一段 <b>正文</b></p><script>坏内容</script>", "html"),
            "标题\n第一段 正文",
        )

    def test_book_is_one_document_per_chapter(self):
        rows = list(book_documents(
            {"datasetId": "book-a", "title": "测试文集", "language": "zh-CN",
             "librarySource": "community", "access": "authenticated"},
            {
                "datasetId": "book-a",
                "itemId": "book-a:volume-1",
                "title": "测试文集 第一卷",
                "language": "zh-CN",
                "librarySource": "jojo",
                "access": "public",
                "metadata": {
                    "authors": ["作者甲"],
                    "publisher": "测试社",
                    "publishedDate": "2020-01-02",
                },
                "content": {"chapters": [
                    {
                        "id": "chapter:1",
                        "order": 1,
                        "title": "第一章",
                        "body": {"format": "html", "value": "<p>第一章正文</p>"},
                    },
                    {
                        "id": "chapter:2",
                        "order": 2,
                        "title": "第二章",
                        "body": {"format": "text", "value": "第二章正文"},
                    },
                ]},
            },
            canonical_object="books/collections/test/items/volume-1.json.gz",
        ))

        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0].document["type"], "book")
        self.assertNotIn("issueYear", rows[0].document)
        self.assertEqual(rows[0].document["title"], "第一章")
        self.assertEqual(rows[0].document["content"], "第一章正文")
        self.assertEqual(rows[0].document["source"], "测试文集")
        self.assertEqual(rows[0].document["date"], "2020-01-02")
        self.assertEqual(rows[0].document["datasetId"], "book-a")
        self.assertEqual(rows[0].document["itemId"], "book-a:volume-1")
        self.assertEqual(rows[0].document["metadata"]["itemTitle"], "测试文集 第一卷")
        self.assertEqual(rows[0].document["metadata"]["chapterId"], "chapter:1")
        self.assertNotIn("librarySource", rows[0].document["metadata"])
        self.assertNotIn("access", rows[0].document["metadata"])
        self.assertNotEqual(rows[0].document_id, rows[1].document_id)

    def test_newspaper_indexes_only_available_body(self):
        available = newspaper_document(
            {
                "date": "1988-09-09",
                "page": 4,
                "ordinal": 12,
                "title": "失明以后",
                "body": "文章正文",
                "status": "available",
                "pdf": "https://example.test/1988-09-09.pdf",
            },
            publication_id="rmrb",
            publication_title="人民日报",
            canonical_object="newspapers/rmrb/data/articles/1988.jsonl.gz",
        )
        missing = newspaper_document(
            {
                "date": "1988-09-09", "page": 4, "ordinal": 13,
                "title": "缺失", "content": "", "status": "missing",
            },
            publication_id="rmrb",
            publication_title="人民日报",
            canonical_object="newspapers/rmrb/data/articles/1988.jsonl.gz",
        )

        self.assertIsNotNone(available)
        assert available is not None
        self.assertEqual(available.document["type"], "newspaper")
        self.assertNotIn("issueYear", available.document)
        self.assertEqual(available.document["datasetId"], "rmrb")
        self.assertEqual(available.document["itemId"], "rmrb:1988-09-09")
        self.assertEqual(available.document["content"], "文章正文")
        self.assertEqual(available.document["metadata"]["page"], 4)
        self.assertEqual(available.document["metadata"]["ordinal"], 12)
        self.assertIsNone(missing)

    def test_newspaper_keeps_legacy_content_fallback(self):
        legacy = newspaper_document(
            {
                "date": "1947-01-01",
                "page": 1,
                "ordinal": 1,
                "title": "旧格式文章",
                "content": "旧格式正文",
                "status": "available",
            },
            publication_id="rmrb",
            publication_title="人民日报",
            canonical_object="newspapers/rmrb/data/articles/1947.jsonl.gz",
        )

        self.assertIsNotNone(legacy)
        assert legacy is not None
        self.assertEqual(legacy.document["content"], "旧格式正文")

    def test_newspaper_indexes_legacy_nonmissing_statuses(self):
        for ordinal, status in enumerate(("repaired", "image", "image-placeholder"), start=1):
            with self.subTest(status=status):
                row = newspaper_document(
                    {
                        "date": "1950-01-01",
                        "page": 1,
                        "ordinal": ordinal,
                        "title": status,
                        "body": "【图片】" if status.startswith("image") else "人工修订正文",
                        "status": status,
                    },
                    publication_id="rmrb",
                    publication_title="人民日报",
                    canonical_object="newspapers/rmrb/data/articles/1950.jsonl.gz",
                )
                self.assertIsNotNone(row)

    def test_current_news_uses_same_business_fields(self):
        row = news_document({
            "articleId": "ap-123",
            "source": {"id": "ap", "name": "AP News"},
            "canonicalUrl": "https://example.test/article",
            "title": "Test story",
            "authors": ["Reporter"],
            "language": "en",
            "publishedAt": "2026-08-29T01:02:03Z",
            "publisherCategories": ["World"],
            "publisherSections": [],
            "body": {"format": "html", "value": "<p>Full story.</p>"},
            "contentStatus": "full",
        }, canonical_object="canonical/ap/articles/hash.json.gz")

        self.assertIsNotNone(row)
        assert row is not None
        self.assertEqual(
            set(row.document),
            {
                "@timestamp", "type", "datasetId", "itemId", "title", "content",
                "date", "source", "metadata",
            },
        )
        self.assertEqual(row.document["type"], "news")
        self.assertEqual(row.document["datasetId"], "ap")
        self.assertEqual(row.document["itemId"], "ap-123")
        self.assertEqual(row.document["content"], "Full story.")

    def test_news_keeps_only_the_latest_canonical_object_per_article(self):
        references = latest_news_references([
            ("canonical/ap/dates/2026/08/2026-08-28.json.gz", {
                "updatedAt": "2026-08-28T01:00:00Z",
                "articles": [{
                    "articleId": "ap:one",
                    "object": "canonical/ap/articles/old.json.gz",
                    "publishedAt": "2026-08-28T00:00:00Z",
                }],
            }),
            ("canonical/ap/dates/2026/08/2026-08-29.json.gz", {
                "updatedAt": "2026-08-29T02:00:00Z",
                "articles": [
                    {
                        "articleId": "ap:one",
                        "object": "canonical/ap/articles/new.json.gz",
                        "publishedAt": "2026-08-29T00:00:00Z",
                    },
                    {
                        "articleId": "ap:two",
                        "object": "canonical/ap/articles/two.json.gz",
                        "publishedAt": "2026-08-29T01:00:00Z",
                    },
                ],
            }),
        ])

        self.assertEqual(
            [reference["object"] for reference in references],
            ["canonical/ap/articles/new.json.gz", "canonical/ap/articles/two.json.gz"],
        )

    def test_logical_id_does_not_change_with_content(self):
        self.assertEqual(
            stable_document_id("newspaper", "rmrb", "1988-09-09", 4, 12),
            stable_document_id("newspaper", "rmrb", "1988-09-09", 4, 12),
        )


MAGAZINE_DATASET = {"type": "magazine", "datasetId": "hq", "title": "红旗"}
MAGAZINE_PATH = "magazines/hq/items/1968/1968-special-1.json.gz"


def magazine_issue():
    return {
        "formatVersion": "jojo-item/1",
        "type": "magazine",
        "datasetId": "hq",
        "itemId": "hq:1968-special-1",
        "title": "红旗 1968年增刊",
        "metadata": {"year": 1968},
        "content": {
            "schema": "jojo-content/magazine/1",
            "articles": [
                {
                    "id": "article:one", "title": "第一篇", "authors": ["作者甲"],
                    "contentState": "available",
                    "body": {"format": "html", "value": "<p>第一段</p><p>续页正文</p>"},
                },
                {
                    "id": "article:two", "title": "第二篇", "authors": [],
                    "contentState": "available", "body": {"format": "text", "value": "正文"},
                },
            ],
            "pages": [
                {"id": "page:cover", "order": 1, "number": None},
                {"id": "page:start", "order": 3, "number": 1},
                {"id": "page:continue", "order": 2, "number": None},
            ],
            "placements": [
                {"articleId": "article:one", "pageId": "page:continue", "role": "continue"},
                {"articleId": "article:one", "pageId": "page:start", "role": "start"},
                {"articleId": "article:two", "pageId": "page:cover", "role": "complete"},
            ],
        },
    }


class MagazineDocumentTest(unittest.TestCase):
    def test_magazine_indexes_available_articles_with_navigation(self):
        issue = magazine_issue()
        issue["content"]["articles"].extend([
            {**issue["content"]["articles"][0], "id": "missing", "contentState": "missing"},
            {**issue["content"]["articles"][0], "id": "rejected", "contentState": "rejected"},
            {
                "id": "empty", "contentState": "available",
                "body": {"format": "html", "value": "<p> </p><script>ignored</script><img>"},
            },
        ])
        first, second = magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH)
        self.assertEqual(first.document_id, stable_document_id(
            "magazine", "hq", "hq:1968-special-1", "article:one",
        ))
        self.assertNotEqual(first.document_id, second.document_id)
        self.assertEqual(
            {key: value for key, value in first.document.items() if key != "@timestamp"},
            {
                "type": "magazine", "datasetId": "hq", "itemId": "hq:1968-special-1",
                "title": "第一篇", "content": "第一段\n续页正文", "source": "红旗", "issueYear": 1968,
                "metadata": {
                    "articleId": "article:one", "itemTitle": "红旗 1968年增刊",
                    "authors": ["作者甲"], "canonicalObject": MAGAZINE_PATH,
                    "page": 3, "printedPage": 1,
                },
            },
        )
        self.assertEqual(second.document["metadata"], {
            "articleId": "article:two", "itemTitle": "红旗 1968年增刊",
            "canonicalObject": MAGAZINE_PATH, "page": 1,
        })

    def test_article_printed_page_takes_priority_over_other_page_sources(self):
        issue = magazine_issue()
        issue["content"]["pages"][1].update(order=5, number=5)
        article = issue["content"]["articles"][0]
        article.update(printedPage=1, extensions={"hongqiArchive": {"printedPage": 2}})
        row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
        self.assertEqual(row.document["metadata"]["page"], 5)
        self.assertEqual(row.document["metadata"]["printedPage"], 1)

    def test_article_retains_printed_page_without_a_physical_placement(self):
        issue = magazine_issue()
        issue["content"]["placements"] = []
        article = issue["content"]["articles"][0]
        for fields in (
            {"printedPage": 1},
            {"printedPage": True, "extensions": {"hongqiArchive": {"printedPage": 1}}},
        ):
            with self.subTest(fields=fields):
                issue["content"]["articles"][0] = {**article, **fields}
                row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
                self.assertNotIn("page", row.document["metadata"])
                self.assertEqual(row.document["metadata"]["printedPage"], 1)

    def test_hongqi_import_preserves_source_printed_pages_independently_of_pdf_pages(self):
        issue = magazine_issue()
        issue["content"]["pages"][1].update(order=5, number=5)
        issue["extensions"] = {"hongqiArchive": {
            "generatedPageIds": ["page:start"],
            "articles": {"article:one": {"printedPage": 1}, "article:two": {"printedPage": 2}},
        }}
        issue["content"]["placements"].pop()
        first, second = magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH)
        self.assertEqual(first.document["metadata"]["page"], 5)
        self.assertEqual(first.document["metadata"]["printedPage"], 1)
        self.assertNotIn("page", second.document["metadata"])
        self.assertEqual(second.document["metadata"]["printedPage"], 2)

        issue["extensions"]["hongqiArchive"]["articles"]["article:one"]["printedPage"] = None
        row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
        self.assertEqual(row.document["metadata"]["page"], 5)
        self.assertNotIn("printedPage", row.document["metadata"])

    def test_generated_page_number_is_used_when_it_has_printed_page_evidence(self):
        issue = magazine_issue()
        issue["extensions"] = {"hongqiArchive": {"generatedPageIds": ["page:start"]}}
        issue["content"]["placements"][2]["pageId"] = "page:start"
        for printed_page in (1, 5):
            with self.subTest(printed_page=printed_page):
                issue["content"]["pages"][1].update(order=5, number=printed_page)
                issue["content"]["articles"][1]["printedPage"] = printed_page
                row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
                self.assertEqual(row.document["metadata"]["page"], 5)
                self.assertEqual(row.document["metadata"]["printedPage"], printed_page)

    def test_issue_label_overrides_numeric_combined_issue_and_supplement_titles(self):
        for title, label, expected in (
            ("红旗 1961年第15期", "1961年第十五、六期", "红旗 1961年第十五、六期"),
            ("红旗 1964年第91期", "1964年增刊第一号", "红旗 1964年增刊第一号"),
            ("红旗 1964年第91期", "红旗 1964年增刊第一号", "红旗 1964年增刊第一号"),
        ):
            with self.subTest(label=label):
                issue = magazine_issue()
                issue["title"] = title
                issue["metadata"]["issueLabel"] = label
                row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
                self.assertEqual(row.document["metadata"]["itemTitle"], expected)

    def test_issue_label_preserves_full_item_title_when_dataset_has_no_title(self):
        dataset = {"type": "magazine", "datasetId": "hq"}
        for issue_label in ("1961年第十五、六期", "1964年增刊第一号"):
            with self.subTest(issue_label=issue_label):
                issue = magazine_issue()
                issue["title"] = f"红旗 {issue_label}"
                issue["metadata"]["issueLabel"] = issue_label
                row = next(magazine_documents(dataset, issue, canonical_object=MAGAZINE_PATH))
                self.assertEqual(row.document["metadata"]["itemTitle"], issue["title"])

    def test_date_year_and_navigation_require_valid_values(self):
        issue = magazine_issue()
        issue["content"]["pages"][1]["order"] = 0
        issue["content"]["placements"][0]["pageId"] = "page:missing"
        for date, year in (
            (None, True), ("1968-02-30", 0), ("1968-2-02", "1968"),
            ("1968-02-02T00:00:00Z", 1968.0), ("", 10000),
        ):
            with self.subTest(date=date, year=year):
                issue["metadata"] = {"publishedDate": date, "year": year}
                row = next(magazine_documents({}, issue, canonical_object=MAGAZINE_PATH))
                self.assertNotIn("date", row.document)
                self.assertNotIn("issueYear", row.document)
                self.assertNotIn("page", row.document["metadata"])
                self.assertNotIn("printedPage", row.document["metadata"])
                self.assertEqual(row.document["source"], issue["title"])

        issue["metadata"] = {"publishedDate": "1968-02-29", "year": 1968}
        issue["title"] = ""
        row = next(magazine_documents({}, issue, canonical_object=MAGAZINE_PATH))
        self.assertEqual(row.document["date"], "1968-02-29")
        self.assertEqual(row.document["issueYear"], 1968)
        self.assertEqual(row.document["source"], "hq")

    def test_valid_continue_placement_is_used_when_start_has_no_page(self):
        issue = magazine_issue()
        issue["content"]["placements"][1]["pageId"] = "page:missing"
        row = next(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))
        self.assertEqual(row.document["metadata"]["page"], 2)
        self.assertNotIn("printedPage", row.document["metadata"])

    def test_rejects_other_item_formats_types_and_content_schemas(self):
        for change in (
            {"formatVersion": "jojo-item/2"}, {"type": "newspaper"}, {"content": {"schema": "unknown"}},
        ):
            with self.subTest(change=change):
                self.assertEqual(list(magazine_documents(
                    MAGAZINE_DATASET, {**magazine_issue(), **change}, canonical_object=MAGAZINE_PATH,
                )), [])


class LocalCanonical(HuggingFaceCanonical):
    def __init__(self, root):
        self.root = root

    def _download(self, path):
        return self.root / path

    def directories(self, path):
        return sorted(str(row.relative_to(self.root)) for row in (self.root / path).iterdir() if row.is_dir())

    def files(self, path, *, recursive=True):
        return sorted(str(row.relative_to(self.root)) for row in (self.root / path).rglob("*") if row.is_file())

    def write(self, path, value):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        data = json.dumps(value).encode()
        target.write_bytes(gzip.compress(data) if target.suffix == ".gz" else data)


class MagazineIteratorTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.source = LocalCanonical(Path(directory.name))
        self.legacy_path = MAGAZINE_PATH.replace("magazines/", "newspapers/")
        issue = magazine_issue()
        self.source.write("magazines/hq/dataset.json", {
            **MAGAZINE_DATASET, "itemPath": "items/{YYYY}/{itemKey}.json.gz",
        })
        self.source.write(MAGAZINE_PATH, issue)
        self.source.write("newspapers/hq/dataset.json", {
            **MAGAZINE_DATASET,
            "items": [
                {"path": "items/1968/1968-special-1.json.gz"},
                {"path": "items/1968/1968-01.json.gz"},
                {"path": "items/1968/1968-02.json.gz"},
            ],
        })
        self.source.write(self.legacy_path, {**issue, "revision": 2})
        self.source.write("newspapers/hq/items/1968/1968-01.json.gz", {
            **issue, "itemId": "hq:1968-01", "metadata": {"publishedDate": "1968-01-01", "year": 1968},
        })
        self.source.write("newspapers/hq/items/1968/1968-02.json.gz", {
            **issue, "itemId": "hq:1968-02", "availability": {"text": "missing", "pdf": "available"},
            "content": {"schema": "jojo-content/magazine/1", "articles": [], "pages": [], "placements": []},
        })
        self.source.write("newspapers/rmrb/dataset.json", {"type": "newspaper", "title": "人民日报"})

    def test_reads_both_roots_deduplicates_and_skips_pdf_only_issues(self):
        rows = list(self.source.iter_magazines({"hq"}))
        self.assertEqual(len(rows), 4)
        self.assertEqual(len({row.document_id for row in rows}), 4)
        self.assertEqual([row.document["itemId"] for row in rows], [
            "hq:1968-special-1", "hq:1968-special-1", "hq:1968-01", "hq:1968-01",
        ])
        self.assertEqual(rows[0].document["metadata"]["canonicalObject"], MAGAZINE_PATH)
        self.assertEqual(rows[-1].document["metadata"]["canonicalObject"],
                         "newspapers/hq/items/1968/1968-01.json.gz")
        self.assertEqual(rows[-1].document["date"], "1968-01-01")
        self.assertEqual(list(self.source.iter_magazines({"rmrb"})), [])

    def test_raises_on_conflicting_copies(self):
        issue = magazine_issue()
        issue["content"]["articles"][0]["body"]["value"] = "另一版本"
        self.source.write(self.legacy_path, issue)
        with self.assertRaisesRegex(ValueError, "hq:1968-special-1") as raised:
            list(self.source.iter_magazines())
        self.assertIn(MAGAZINE_PATH, str(raised.exception))
        self.assertIn(self.legacy_path, str(raised.exception))

    def test_raises_when_copies_disagree_on_issue_label_or_source_printed_page(self):
        for change in (
            {"metadata": {"year": 1968, "issueLabel": "1968年特刊"}},
            {"extensions": {"hongqiArchive": {"articles": {"article:one": {"printedPage": 2}}}}},
        ):
            with self.subTest(change=change):
                self.source.write(self.legacy_path, {**magazine_issue(), **change})
                with self.assertRaisesRegex(ValueError, "杂志期内容冲突"):
                    list(self.source.iter_magazines())

    def test_newspaper_iterator_skips_legacy_magazine_dataset(self):
        with patch.object(self.source, "files", wraps=self.source.files) as files:
            self.assertEqual(list(self.source.iter_newspapers()), [])
        files.assert_called_once_with("newspapers/rmrb/data/articles")


class SyncCliTest(unittest.TestCase):
    def test_magazine_is_opt_in_and_uses_pinned_revision_and_publication_filter(self):
        source = Mock()
        source.revision_sha.return_value = "pinned-commit"
        for name in ("iter_books", "iter_newspapers", "iter_news", "iter_magazines"):
            getattr(source, name).return_value = iter(())
        with patch("es_sync.HuggingFaceCanonical", return_value=source), patch("sys.stdout", new_callable=io.StringIO):
            self.assertEqual(main(["--dry-run"]), 0)
            source.iter_books.assert_called_once_with()
            source.iter_newspapers.assert_called_once_with(None)
            source.iter_news.assert_called_once_with(None, since=None, until=None)
            source.iter_magazines.assert_not_called()
            for publications in ([], ["--publication", "hq"]):
                with self.subTest(publications=publications):
                    source.reset_mock()
                    source.iter_magazines.side_effect = lambda _: self.pinned_magazines(source)
                    self.assertEqual(main(["--dry-run", "--types", "magazine", *publications]), 0)
                    source.iter_magazines.assert_called_once_with({"hq"} if publications else None)
                    source.iter_newspapers.assert_not_called()

    def pinned_magazines(self, source):
        self.assertEqual(source.revision, "pinned-commit")
        return iter(())


class FakeClient:
    def __init__(self, mapping=None, existing=None):
        self.mapping = mapping or UNIFIED_MAPPING
        self.existing = existing or {}
        self.last_bulk = ""

    def request(self, method, path, body=None):
        if path.endswith("/_mapping") and method == "GET":
            return 200, {"backing-index": {"mappings": self.mapping}}
        if path.endswith("/_search") and method == "POST":
            document_ids = body["query"]["ids"]["values"]
            hits = [
                {"_id": document_id, "_source": self.existing[document_id]}
                for document_id in document_ids
                if document_id in self.existing
            ]
            return 200, {"hits": {"hits": hits}}
        raise AssertionError((method, path, body))

    def request_raw(self, method, path, body):
        self.last_bulk = body
        items = []
        lines = body.strip().splitlines()
        for position in range(0, len(lines), 2):
            document_id = json.loads(lines[position])["create"]["_id"]
            status = 409 if document_id in self.existing else 201
            if status == 201:
                self.existing[document_id] = json.loads(lines[position + 1])
            items.append({"create": {"status": status}})
        return 200, {"errors": any(item["create"]["status"] >= 400 for item in items), "items": items}


class AppendOnlySyncTest(unittest.TestCase):
    def book_row(self):
        return next(book_documents(
            {"datasetId": "book-a", "title": "测试书"},
            {"datasetId": "book-a", "itemId": "book-a:full", "title": "测试书",
             "librarySource": "jojo", "access": "public",
             "content": {"chapters": [{"id": "c1", "title": "一", "body": {"format": "text", "value": "正文"}}]}},
            canonical_object="books/collections/test/items/full.json.gz",
        ))

    def test_magazine_reruns_and_changed_article_or_year_requires_repair(self):
        client = FakeClient()
        sync = AppendOnlySync(client, "test", revision_heads={})
        issue = magazine_issue()

        def rows():
            return list(magazine_documents(MAGAZINE_DATASET, issue, canonical_object=MAGAZINE_PATH))

        first = sync.run(rows())
        self.assertEqual((first.created, first.unchanged, first.conflicts, first.failed), (2, 0, 0, 0))
        article_id = rows()[0].document_id
        client.last_bulk = ""
        with patch("es_sync.datetime") as clock:
            clock.now.return_value.isoformat.return_value = "2026-12-12T03:04:05+00:00"
            rerun = sync.run(rows())
        self.assertEqual((rerun.created, rerun.unchanged, rerun.conflicts, rerun.failed), (0, 2, 0, 0))

        issue["revision"] = 2
        issue["content"]["articles"][0]["title"] = "修订标题"
        issue["content"]["articles"][0]["body"]["value"] = "修订正文"
        issue["content"]["pages"][1]["order"] = 4
        changed = sync.run(rows())
        self.assertEqual(changed.conflict_ids, [article_id])
        self.assertEqual(changed.unchanged, 1)

        issue = magazine_issue()
        issue["metadata"]["year"] = 1969
        self.assertEqual(sync.run(rows()).conflict_ids, [row.document_id for row in rows()])
        self.assertEqual(client.last_bulk, "")

    def test_prior_mapping_remains_usable_for_default_sync_only(self):
        mapping = deepcopy(UNIFIED_MAPPING)
        self.assertEqual(mapping["properties"].pop("issueYear"), {"type": "integer"})
        client = FakeClient(mapping=mapping)
        result = ensure_unified_mapping(client, "test")
        self.assertNotIn("issueYear", result["fields"])
        with self.assertRaisesRegex(ValueError, "issueYear"):
            ensure_unified_mapping(client, "test", require_issue_year=True)

    def test_data_stream_mapping_reads_latest_write_backing_index(self):
        prior = deepcopy(UNIFIED_MAPPING)
        prior["properties"].pop("issueYear")
        client = FakeClient()
        with patch.object(client, "request", return_value=(200, {
            ".ds-jojo-test-2026.08.30-000002": {"mappings": prior},
            ".ds-jojo-test-2026.08.30-000001": {"mappings": prior},
            ".ds-jojo-test-2026.09.30-000003": {"mappings": UNIFIED_MAPPING},
        })):
            result = ensure_unified_mapping(client, "jojo-test", require_issue_year=True)
        self.assertIn("issueYear", result["fields"])

    def test_book_policy_changes_reuse_original_and_repaired_documents_without_writes(self):
        row = self.book_row()
        for repaired in (False, True):
            for policy in ({}, {"access": "authenticated"}, {"librarySource": "community"},
                           {"access": "public", "librarySource": "jojo"}):
                with self.subTest(repaired=repaired, policy=policy):
                    active_id = "repair-id" if repaired else row.document_id
                    existing = {**row.document, "metadata": {**row.document["metadata"], **policy}}
                    snapshot = deepcopy(existing)
                    client = FakeClient(existing={active_id: existing})
                    result = AppendOnlySync(client, "test", revision_heads={row.document_id: active_id}).run([row])
                    self.assertEqual((result.unchanged, result.created, result.conflicts, result.failed), (1, 0, 0, 0))
                    self.assertEqual(client.last_bulk, "")
                    self.assertEqual(existing, snapshot)

    def test_book_content_and_other_metadata_changes_still_conflict(self):
        row = self.book_row()
        changes = ({"title": "新标题"}, {"content": "修订正文"},
                   {"metadata": {**row.document["metadata"], "chapterOrder": 2}},
                   {"metadata": {**row.document["metadata"], "authors": ["新作者"]}})
        for repaired in (False, True):
            for change in changes:
                with self.subTest(repaired=repaired, change=change):
                    active_id = "repair-id" if repaired else row.document_id
                    legacy = {**row.document, "metadata": {**row.document["metadata"], "access": "authenticated", "librarySource": "community"}}
                    client = FakeClient(existing={active_id: legacy})
                    result = AppendOnlySync(client, "test", revision_heads={row.document_id: active_id}).run([
                        IndexedDocument(row.document_id, {**row.document, **change}),
                    ])
                    self.assertEqual((result.conflicts, result.created), (1, 0))
                    self.assertEqual(result.conflict_ids, [active_id])
                    self.assertEqual(client.last_bulk, "")

    def test_policy_field_compatibility_is_limited_to_books(self):
        row = self.book_row()
        for document_type in ("news", "newspaper"):
            with self.subTest(document_type=document_type):
                document = {**row.document, "type": document_type}
                existing = {**document, "metadata": {**document["metadata"], "access": "authenticated"}}
                client = FakeClient(existing={row.document_id: existing})
                result = AppendOnlySync(client, "test").run([IndexedDocument(row.document_id, document)])
                self.assertEqual(result.conflicts, 1)
                self.assertEqual(client.last_bulk, "")

    def test_mapping_accepts_only_the_strict_unified_contract(self):
        client = FakeClient(mapping=UNIFIED_MAPPING)
        result = ensure_unified_mapping(client, "test")

        self.assertTrue(result["valid"])
        self.assertEqual(result["schema"], "jojo-search/1")
        self.assertEqual(UNIFIED_MAPPING["properties"]["metadata"]["enabled"], False)

    def test_polluted_dynamic_mapping_is_rejected_before_sync(self):
        client = FakeClient(mapping={
            "dynamic": True,
            "properties": {
                **UNIFIED_MAPPING["properties"],
                "releaseId": {"type": "text"},
                "metadata": {"properties": {"publicationId": {"type": "text"}}},
            },
        })

        with self.assertRaisesRegex(ValueError, "dynamic.*strict.*旧格式字段.*releaseId"):
            ensure_unified_mapping(client, "test")

    def test_incomplete_mapping_is_rejected_instead_of_mutated(self):
        client = FakeClient(mapping={
            "dynamic": "strict",
            "properties": {"@timestamp": {"type": "date"}},
        })

        with self.assertRaisesRegex(ValueError, "缺少字段"):
            ensure_unified_mapping(client, "test")

    def test_rerun_is_unchanged_but_different_body_is_a_conflict(self):
        base = {
            "@timestamp": "1988-09-09",
            "type": "newspaper",
            "datasetId": "rmrb",
            "itemId": "rmrb:1988-09-09",
            "title": "失明以后",
            "content": "原正文",
            "date": "1988-09-09",
            "source": "人民日报",
            "metadata": {"publicationId": "rmrb", "page": 4, "ordinal": 12},
        }
        client = FakeClient(existing={"same": base, "changed": base})
        result = AppendOnlySync(client, "test", batch_size=10).run([
            IndexedDocument("new", base),
            IndexedDocument("same", {**base, "@timestamp": "2026-08-29T00:00:00Z"}),
            IndexedDocument("changed", {**base, "content": "修订正文"}),
        ])

        self.assertEqual(result.created, 1)
        self.assertEqual(result.unchanged, 1)
        self.assertEqual(result.conflicts, 1)
        self.assertEqual(result.conflict_ids, ["changed"])
        bulk_actions = [
            json.loads(line)["create"]["_id"]
            for line in client.last_bulk.strip().splitlines()[::2]
        ]
        self.assertEqual(bulk_actions, ["new"])

    def test_serverless_id_search_makes_rerun_idempotent(self):
        document = {
            "@timestamp": "2026-08-29",
            "type": "news",
            "datasetId": "xinhua",
            "itemId": "xinhua:one",
            "title": "标题",
            "content": "正文",
            "date": "2026-08-29",
            "source": "新华社",
            "metadata": {"articleId": "one"},
        }
        client = FakeClient(existing={"same": document})
        result = AppendOnlySync(client, "test").run([IndexedDocument("same", document)])

        self.assertEqual(result.unchanged, 1)
        self.assertEqual(result.conflicts, 0)

    def test_sync_compares_canonical_with_the_active_repair(self):
        base = {
            "@timestamp": "1988-09-09",
            "type": "newspaper",
            "datasetId": "rmrb",
            "itemId": "rmrb:1988-09-09",
            "title": "失明以后",
            "content": "正文 B",
            "date": "1988-09-09",
            "source": "人民日报",
            "metadata": {"page": 4, "ordinal": 12},
        }
        client = FakeClient(existing={
            "base-id": {**base, "content": "正文 A"},
            "repair-id": base,
        })
        result = AppendOnlySync(
            client,
            "test",
            revision_heads={"base-id": "repair-id"},
        ).run([IndexedDocument("base-id", base)])

        self.assertEqual(result.unchanged, 1)
        self.assertEqual(result.conflicts, 0)
        self.assertEqual(result.created, 0)

    def test_sync_reports_conflict_against_the_active_repair_id(self):
        canonical = {
            "@timestamp": "1988-09-09",
            "type": "newspaper",
            "datasetId": "rmrb",
            "itemId": "rmrb:1988-09-09",
            "title": "失明以后",
            "content": "正文 C",
            "date": "1988-09-09",
            "source": "人民日报",
            "metadata": {"page": 4, "ordinal": 12},
        }
        client = FakeClient(existing={
            "base-id": {**canonical, "content": "正文 A"},
            "repair-id": {**canonical, "content": "正文 B"},
        })
        result = AppendOnlySync(
            client,
            "test",
            revision_heads={"base-id": "repair-id"},
        ).run([IndexedDocument("base-id", canonical)])

        self.assertEqual(result.conflicts, 1)
        self.assertEqual(result.conflict_ids, ["repair-id"])

    def test_sync_respects_an_applied_deletion(self):
        document = {
            "@timestamp": "2026-08-29",
            "type": "news",
            "datasetId": "xinhua",
            "itemId": "xinhua:one",
            "title": "标题",
            "content": "正文",
            "date": "2026-08-29",
            "source": "新华社",
            "metadata": {},
        }
        result = AppendOnlySync(
            FakeClient(existing={"base-id": document}),
            "test",
            revision_heads={"base-id": None},
        ).run([IndexedDocument("base-id", document)])

        self.assertEqual(result.unchanged, 1)
        self.assertEqual(result.conflicts, 0)
        self.assertEqual(result.created, 0)


if __name__ == "__main__":
    unittest.main()
