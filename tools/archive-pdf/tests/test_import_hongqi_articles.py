from contextlib import closing
import gzip
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from canonicalize_magazines import build_item, write_json_gz
from import_hongqi_articles import (
    Article, BLACK_AND_WHITE, COLOR, IDENTICAL_197507, NAMESPACE, VERIFIED_PAGE_MAP,
    item_path, mapped_pages, plan_import, read_object,
)


SCRIPT = Path(__file__).resolve().parents[1] / "import_hongqi_articles.py"


class VerifiedHongqiPageMapTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mapping = read_object(VERIFIED_PAGE_MAP)
        cls.items = cls.mapping["items"]

    def test_builtin_map_structure(self):
        self.assertRegex(self.mapping["sqliteSha256"], r"^[0-9a-f]{64}$")
        self.assertEqual(len(self.items), 284)
        for key, rule in self.items.items():
            with self.subTest(key=key):
                self.assertRegex(key, r"^[0-9]{6}$")
                self.assertRegex(rule["pdfSha256"], r"^[0-9a-f]{64}$")
                count = rule["pageCount"]
                self.assertIs(type(count), int)
                self.assertGreater(count, 0)
                if "maxAlignedSourcePage" in rule:
                    self.assertIs(type(rule["maxAlignedSourcePage"]), int)
                    self.assertLessEqual(1, rule["maxAlignedSourcePage"])
                    self.assertLessEqual(rule["maxAlignedSourcePage"], count)
                    self.assertNotIn("segments", rule)
                    continue
                previous_source_end = previous_target_end = 0
                for segment in rule["segments"]:
                    start, end, offset = (
                        segment["sourceStart"], segment["sourceEnd"], segment["offset"]
                    )
                    for value in (start, end, offset):
                        self.assertIs(type(value), int)
                    self.assertLess(previous_source_end, start)
                    self.assertLessEqual(start, end)
                    self.assertLess(previous_target_end, start + offset)
                    self.assertLessEqual(end + offset, count)
                    previous_source_end, previous_target_end = end, end + offset

    def _pages(self, key, start, end, resource="primary", item_rule=None):
        article = Article({
            "article_id": "sample", "resource_id": resource,
            "pdf_page": start, "pdf_end_page": end,
        })
        return mapped_pages(article, resource, item_rule or {}, {}, self.items[key], {})

    def test_segmented_alignment_corrects_source_pages_beyond_target_count(self):
        cases = [
            ("196114", 1, 2, (1, 2)),
            ("196114", 2, 4, None),
            ("196114", 4, 48, (3, 47)),
            ("197312", 1, 3, (1, 3)),
            ("197312", 4, 5, None),
            ("197312", 5, 89, (4, 88)),
            ("197312", 90, 97, None),
        ]
        for key, start, end, expected in cases:
            with self.subTest(key=key, start=start, end=end):
                self.assertEqual(self._pages(key, start, end)[0], expected)

    def test_prefix_alignment_stops_at_verified_end(self):
        self.assertEqual(self._pages("197012", 64, 65), ((64, 65), None))
        self.assertEqual(self._pages("197012", 65, 66), (None, "unverified"))
        self.assertEqual(self._pages("197001", 81, 81), ((81, 81), None))
        self.assertEqual(self._pages("197001", 82, 82), (None, "unverified"))

    def test_uncertified_editions_and_alternate_resource_stay_unplaced(self):
        self.assertEqual(self._pages("195813", 3, 4), (None, "unverified"))
        self.assertEqual(self._pages("195902", 17, 18), (None, "unverified"))
        self.assertEqual(self._pages("196001", 1, 2), (None, "unverified"))
        self.assertEqual(self._pages("196001", 2, 2), ((2, 2), None))
        self.assertEqual(self._pages("196124", 40, 41, BLACK_AND_WHITE), ((40, 41), None))
        self.assertEqual(self._pages("196124", 40, 41, COLOR), (None, "unverified"))

    def test_explicit_overrides_take_precedence_over_verified_segments(self):
        self.assertEqual(self._pages("196114", 4, 5, item_rule={"offset": 0}), ((4, 5), None))
        self.assertEqual(self._pages("196114", 4, 5, item_rule={"unverified": True}),
                         (None, "unverified"))
        self.assertEqual(self._pages("197312", 90, 97, item_rule={
            "articles": {"sample": {"start": 85, "end": 88}},
        }), ((85, 88), None))


class ImportHongqiTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.sqlite = self.root / "synthetic #?.sqlite3"
        self.canonical = self.root / "magazines" / "hq"
        self.report = self.root / "report.json"
        self.page_map = self.root / "page-map.json"
        self.dataset_path = self.canonical / "dataset.json"
        self._create_sqlite()
        entries = []
        for key in ("195801", "196115", "196116", "196124", "196224", "196491", "197507", "197701"):
            manifest = f"items/{key[:4]}/{key}/manifest.jox"
            pdf = b"%PDF-1.7\n" + key.encode()
            item = build_item("hq", key, pdf, manifest, "2026-01-01T00:00:00Z")
            item["revision"] = 3
            item["manifestObject"] = manifest
            if key == "195801":
                item["metadata"]["publishedDate"] = "1958-06-01"
            write_json_gz(self.canonical / item_path(key), item)
            asset = self.canonical / item["assets"][0]["path"]
            asset.parent.mkdir(parents=True, exist_ok=True)
            asset.write_bytes(pdf)
            entries.append({
                "itemKey": key, "path": item_path(key).as_posix(),
                "manifestObject": manifest, "availability": item["availability"],
            })
        self.dataset_path.write_text(json.dumps({
            "datasetId": "hq", "type": "magazine", "revision": 9, "items": entries,
        }))
        self.mapping = {
            "items": {
                "195801": {"offset": 1, "pageCount": 9, "articles": {"manual": {"start": 8, "end": 8}}},
                "196115": {"offset": 0, "pageCount": 8},
                "196124": {"offset": 0, "pageCount": 41},
                "196491": {"offset": 0, "pageCount": 9},
                "197507": {"offset": 0, "pageCount": 9},
            },
            "resources": {"ordinary": {"offset": 2, "articles": {"hold": {"unverified": True}}}},
        }
        self._write_map()

    def _create_sqlite(self):
        first, second = sorted(IDENTICAL_197507)
        with closing(sqlite3.connect(self.sqlite)) as db, db:
            db.executescript("""
                CREATE TABLE issue (
                    id TEXT PRIMARY KEY, year INTEGER, label TEXT, issue_order INTEGER,
                    scan_source TEXT, scan_filename TEXT
                );
                CREATE TABLE article (
                    id TEXT UNIQUE, article_id TEXT, resource_id TEXT, title TEXT,
                    body TEXT, year INTEGER, issue TEXT, issue_order INTEGER,
                    authors TEXT, pdf_page INTEGER, pdf_end_page INTEGER, printed_page INTEGER,
                    scan_url TEXT
                );
            """)
            issues = [
                ("ordinary", 1958, "第一期", 1),
                ("combined", 1961, "第十五、六期", 15),
                (BLACK_AND_WHITE, 1961, "第二十四期", 24),
                (COLOR, 1961, "第二十四期", 24),
                ("absent", 1962, "第二十三、二十四期", 23),
                ("supplement", 1964, "增刊第一号", 101),
                (first, 1975, "第七期", 7),
                (second, 1975, "第七期", 7),
            ]
            db.executemany("INSERT INTO issue VALUES (?, ?, ?, ?, NULL, NULL)", issues)
            sources = {rid: (year, label, order) for rid, year, label, order in issues}
            rows = [
                ("ordinary", "ordinary", "普通期正文", "合成正文 <示例>", 3, 4),
                ("ordinary", "manual", "手动定位", "合成正文", 4, 5),
                ("ordinary", "hold", "尚待核验", "合成正文", None, None),
                ("ordinary", "overflow", "超范围", "合成正文", 8, 9),
                ("combined", "combined", "合刊正文", "合成正文", 3, 3),
                (BLACK_AND_WHITE, "bw", "两版同文", "黑白合成正文", 3, 4),
                (COLOR, "color", "两版同文", "彩色合成正文", 3, 5),
                (COLOR, "color-only", "彩版独有", "合成正文", 40, 41),
                ("absent", "absent", "缺失期正文", "合成正文", 1, 1),
                ("supplement", "missing", "增刊目录条目", " ", 5, 4),
                (first, "duplicate", "重复资源正文", "合成正文", 2, 3),
                (second, "duplicate", "重复资源正文", "合成正文", 2, 3),
            ]
            db.executemany("INSERT INTO article VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
                (f"{rid}:{aid}", aid, rid, title, body, *sources[rid], "甲、乙", start, end,
                 1 if aid in {"ordinary", "hold"} else None, rid)
                for rid, aid, title, body, start, end in rows
            ])

    def _write_map(self):
        self.page_map.write_text(json.dumps(self.mapping))

    def _run(self, *args, code=0):
        command = [
            sys.executable, str(SCRIPT), "--sqlite", str(self.sqlite),
            "--canonical-dir", str(self.canonical), "--page-map", str(self.page_map),
            "--report", str(self.report), *map(str, args),
        ]
        result = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(result.returncode, code, result.stderr)
        return result

    def _item(self, key, root=None):
        return json.loads(gzip.decompress(((root or self.canonical) / item_path(key)).read_bytes()))

    def _snapshot(self, root=None):
        root = root or self.canonical
        return {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}

    def _report(self):
        return json.loads(self.report.read_text())

    def test_builtin_alignment_requires_both_snapshot_hashes(self):
        mapping = read_object(VERIFIED_PAGE_MAP)
        key = "195801"
        issue_path = self.canonical / item_path(key)
        item = self._item(key)
        pdf = next(asset for asset in item["assets"] if asset["role"] == "issue-pdf")
        for source_matches, pdf_matches, expected in [
            (True, True, 3),
            (True, False, 0),
            (False, True, 0),
        ]:
            with self.subTest(source_matches=source_matches, pdf_matches=pdf_matches):
                source_hash = mapping["sqliteSha256"] if source_matches else "0" * 64
                pdf["sha256"] = mapping["items"][key]["pdfSha256"] if pdf_matches else "0" * 64
                issue_path.write_bytes(gzip.compress(json.dumps(item).encode()))
                with closing(sqlite3.connect(self.sqlite)) as db:
                    db.row_factory = sqlite3.Row
                    report, _ = plan_import(db, self.canonical, {}, {}, source_hash, True)
                available_for_issue = 4
                unplaced = sum(row["itemKey"] == key for row in report["unplacedArticles"])
                self.assertEqual(available_for_issue - unplaced, expected)

    def test_dry_run_and_implicit_report_mode_leave_inputs_untouched(self):
        initial = self._snapshot()
        sqlite_before = self.sqlite.read_bytes()
        output = self.root / "output"
        self._run("--dry-run", "--output-dir", output)
        self.assertFalse(output.exists())
        self.assertTrue(self._report()["dryRun"])
        self.assertFalse(self._report()["canonicalWritten"])
        self._run()
        self.assertEqual(self._snapshot(), initial)
        self.assertEqual(self.sqlite.read_bytes(), sqlite_before)
        self.assertFalse(self.sqlite.with_name(self.sqlite.name + "-journal").exists())

    def test_formal_import_preserves_pdf_and_is_byte_idempotent(self):
        initial = self._snapshot()
        original = self._item("195801")
        self._run("--output-dir", self.canonical,
                  "--expected-sha256", hashlib.sha256(self.sqlite.read_bytes()).hexdigest())
        first = self._snapshot()
        for path in initial:
            if path.parts[0] == "assets" or path in map(item_path, ("196116", "196224", "197701")):
                self.assertEqual(first[path], initial[path])
        issue = self._item("195801")
        for key in ("assets", "identifiers", "manifestObject"):
            self.assertEqual(issue[key], original[key])
        self.assertEqual(issue["provenance"]["source"], "delivery-jox")
        self.assertEqual(issue["provenance"][NAMESPACE]["dataTag"], "v0.2.0")
        self.assertEqual(issue["metadata"]["publishedDate"], "1958-06-01")
        combined = self._item("196115")
        self.assertEqual(combined["metadata"]["issueLabel"], "1961年第十五、六期")
        self.assertEqual(combined["title"], "红旗 1961年第十五、六期")
        self.assertEqual(combined["itemId"], "hq:196115")
        self.assertIsNone(combined["metadata"]["publishedDate"])
        self.assertEqual(combined["extensions"][NAMESPACE]["issueAliases"], ["196116"])
        self.assertEqual(issue["revision"], 4)
        self.assertEqual(issue["availability"], {"pdf": "available", "text": "available"})
        dataset = json.loads(self.dataset_path.read_text())
        self.assertEqual(dataset["revision"], 10)
        self.assertEqual(dataset["items"][0]["availability"], issue["availability"])
        self.assertEqual(dataset["items"][0]["manifestObject"], original["manifestObject"])

        self._run("--output-dir", self.canonical)
        self.assertEqual(self._snapshot(), first)
        report = self._report()
        self.assertEqual(report["changedItems"], [])
        self.assertFalse(report["datasetChanged"])
        self.assertFalse(report["canonicalWritten"])

    def test_page_overrides_and_missing_article(self):
        self._run("--output-dir", self.canonical)
        content = self._item("195801")["content"]
        articles = {row["id"]: row for row in content["articles"]}
        article = articles["article:ordinary"]
        self.assertEqual(article["authors"], ["甲", "乙"])
        self.assertEqual(article["body"], {"format": "text", "value": "合成正文 <示例>"})
        self.assertEqual(article["printedPage"], 1)
        self.assertEqual(articles["article:hold"]["printedPage"], 1)
        self.assertNotIn("printedPage", articles["article:manual"])
        self.assertEqual([(page["order"], page["number"]) for page in content["pages"]], [
            (5, 1), (6, None), (8, None),
        ])
        self.assertEqual([
            (row["articleId"], row["pageId"], row["role"]) for row in content["placements"]
        ], [
            ("article:ordinary", "page:05", "start"),
            ("article:ordinary", "page:06", "continue"),
            ("article:manual", "page:08", "complete"),
        ])
        supplement = self._item("196491")
        self.assertEqual(supplement["metadata"]["issueLabel"], "1964年增刊第一号")
        self.assertEqual(supplement["title"], "红旗 1964年增刊第一号")
        self.assertEqual(supplement["itemId"], "hq:196491")
        self.assertEqual(supplement["content"]["articles"][0]["contentState"], "missing")
        self.assertEqual(supplement["content"]["placements"], [])
        self.assertEqual(supplement["availability"]["text"], "missing")
        self.assertEqual({row["articleId"]: row["reason"] for row in self._report()["unplacedArticles"]}, {
            "hold": "unverified", "overflow": "outOfBounds", "color-only": "unverified",
        })

    def test_page_backfill_keeps_article_ids_and_leaves_conflicting_page_numbers_unknown(self):
        with closing(sqlite3.connect(self.sqlite)) as db, db:
            db.execute("UPDATE article SET printed_page = 2 WHERE article_id = 'hold'")
        self._run("--output-dir", self.canonical)
        original = self._item("195801")

        self.mapping["resources"]["ordinary"]["articles"]["hold"] = {"start": 5, "end": 5}
        self._write_map()
        self._run("--output-dir", self.canonical)
        updated = self._item("195801")
        self.assertEqual(updated["revision"], original["revision"] + 1)
        self.assertEqual(updated["content"]["articles"], original["content"]["articles"])
        self.assertEqual(updated["content"]["pages"][0]["order"], 5)
        self.assertIsNone(updated["content"]["pages"][0]["number"])
        self.assertIn({
            "id": "placement:hold:5", "articleId": "article:hold",
            "pageId": "page:05", "role": "complete", "order": 1,
        }, updated["content"]["placements"])

    def test_report_counts_collision_aliases_and_exact_unmatched_keys(self):
        self._run("--output-dir", self.canonical)
        report = self._report()
        counts = {
            "canonicalItems": 8, "sourceResources": 8, "sourceIssues": 6, "sourceArticles": 12,
            "matchedIssues": 5, "unmatchedIssueCount": 1, "unmatchedArticleCount": 1,
            "generatedArticles": 9, "availableArticles": 8, "missingArticleCount": 1,
            "placedArticles": 5, "unplacedArticleCount": 3, "deduplicatedArticles": 2,
        }
        self.assertEqual({key: report[key] for key in counts}, counts)
        self.assertEqual(report["unmatchedIssues"][0]["itemKey"], "196223")
        self.assertEqual(report["unmatchedIssues"][0]["articles"][0]["articleId"], "absent")
        self.assertEqual(report["missingArticles"][0]["reasons"], ["emptyBody", "reversedSourcePages"])
        self.assertEqual([row["kind"] for row in report["collisions"]], ["alternateEditions", "identical"])

        edition = self._item("196124")
        self.assertEqual([row["id"] for row in edition["content"]["articles"]], [
            "article:bw", "article:color-only",
        ])
        self.assertEqual(edition["extensions"][NAMESPACE]["primaryResourceId"], BLACK_AND_WHITE)
        self.assertEqual(edition["extensions"][NAMESPACE]["articles"]["article:bw"]["aliases"][0]["pdfEndPage"], 5)
        duplicate = self._item("197507")["extensions"][NAMESPACE]
        self.assertEqual(duplicate["resourceAliases"], [max(IDENTICAL_197507)])
        self.assertEqual(duplicate["articles"]["article:duplicate"]["aliases"][0]["resourceId"],
                         max(IDENTICAL_197507))

    def test_independent_output_and_resumed_revision_after_policy_change(self):
        before = self._snapshot()
        output = self.root / "staged"
        output.mkdir()
        self._run("--output-dir", output)
        self.assertEqual(self._snapshot(), before)
        self.assertEqual(self._snapshot(output)[item_path("197701")], before[item_path("197701")])
        policy = self.root / "policy.json"
        policy.write_text(json.dumps({"196124": {"primaryResourceId": COLOR}}))
        self._run("--output-dir", output, "--collision-policy", policy)
        issue = self._item("196124", output)
        self.assertEqual(issue["revision"], 5)
        self.assertEqual(issue["extensions"][NAMESPACE]["primaryResourceId"], COLOR)
        self.assertEqual([row["id"] for row in issue["content"]["articles"]], [
            "article:color", "article:color-only",
        ])
        self.assertEqual(self._report()["changedItems"], ["196124"])
        self.assertFalse(self._report()["datasetChanged"])

    def test_preserves_existing_content_and_updates_previous_generated_placements(self):
        issue = self._item("195801")
        issue["content"]["articles"].append({
            "id": "article:editorial", "order": 1, "contentState": "available",
        })
        issue["content"]["pages"].append({"id": "page:editorial", "order": 5})
        issue["content"]["placements"].append({
            "id": "placement:editorial", "pageId": "page:editorial",
            "articleId": "article:editorial", "order": 1, "role": "complete",
        })
        write_json_gz(self.canonical / item_path("195801"), issue)
        self._run("--output-dir", self.canonical)
        first = self._item("195801")
        self.assertIn("page:editorial", [
            row["pageId"] for row in first["content"]["placements"] if row["articleId"] == "article:ordinary"
        ])
        self.mapping["resources"]["ordinary"]["unverified"] = True
        self.mapping["items"]["195801"].pop("articles")
        self._write_map()
        self._run("--output-dir", self.canonical)
        second = self._item("195801")
        self.assertEqual(second["revision"], 5)
        self.assertEqual(second["content"]["pages"], issue["content"]["pages"])
        self.assertEqual(second["content"]["placements"], issue["content"]["placements"])
        self.assertEqual(second["content"]["articles"][0], issue["content"]["articles"][0])

    def test_rejects_sha256_mismatch_before_writing(self):
        initial = self._snapshot()
        result = self._run("--expected-sha256", "0" * 64, "--output-dir", self.canonical, code=2)
        self.assertIn("SQLite SHA-256 mismatch", result.stderr)
        self.assertEqual(self._snapshot(), initial)
        self.assertFalse(self.report.exists())

    def test_unresolved_collision_writes_report_without_partial_import(self):
        with closing(sqlite3.connect(self.sqlite)) as db, db:
            db.execute("INSERT INTO issue VALUES ('unknown-edition', 1958, '第一期', 1, NULL, NULL)")
        initial = self._snapshot()
        self._run("--output-dir", self.canonical, code=2)
        self.assertEqual(self._snapshot(), initial)
        self.assertEqual(self._report()["unresolvedCollisions"], [
            {"itemKey": "195801", "resourceIds": ["ordinary", "unknown-edition"]},
        ])


if __name__ == "__main__":
    unittest.main()
