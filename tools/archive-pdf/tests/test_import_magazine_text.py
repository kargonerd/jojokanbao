from __future__ import annotations

import gzip
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

TOOLS_ARCHIVE_PDF = Path(__file__).resolve().parents[1]
TOOLS_ADMIN_SERVER = Path(__file__).resolve().parents[2] / "jojo-admin" / "server"
sys.path.insert(0, str(TOOLS_ARCHIVE_PDF))
sys.path.insert(0, str(TOOLS_ADMIN_SERVER))

import import_magazine_text as imt  # noqa: E402
from es_sync import magazine_documents  # noqa: E402


class TestImportMagazineText(unittest.TestCase):
    def test_strip_scraper_noise_and_convert_semantic_html(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            year_dir = Path(tmp) / "2025"
            img_dir = year_dir / "images"
            img_dir.mkdir(parents=True)
            img1 = img_dir / "2025-01_01_1.jpg"
            img1.write_bytes(b"\xff\xd8\xff\xe0fake-jpeg-data")

            raw = (
                "<p></p>"
                '<p>\u3000\u3000<b>重要导语</b>，参看<1978>文献与<B0—lshevism。</p>'
                '<div align="center"><img src="images/2025-01_01_1.jpg"></div><br>'
                '<table width="700" border="0"><tbody><tr><td class="pic">\u3000\u3000新华社记者/摄</td></tr></tbody></table>'
                '<input type="radio" name="&lt;div align=" center"="">'
                "<p><p></p><p>\u3000\u3000第二段正文。</p></p>"
                '<a id="translateLink">繁體</a><script>alert(1)</script>'
                '<div id="news"><span class="sha_left">相关报道：</span></div>'
                '<ul><li><a href="https://s.fjlib.net:6443/interlibSSO/goto/1">噪点链接</a></li></ul>'
            )
            converted = imt.convert_article_html(
                raw,
                year_dir=year_dir,
                article_title="实施宏观政策",
                asset_cache={},
            )

            self.assertEqual(converted.warnings, [])
            self.assertEqual(len(converted.asset_refs), 1)
            asset_id = converted.asset_refs[0]
            self.assertIn(f'<figure data-asset-id="{asset_id}"><figcaption>新华社记者/摄</figcaption></figure>', converted.html)
            self.assertIn("<strong>重要导语</strong>", converted.html)
            self.assertIn("&lt;1978&gt;", converted.html)
            self.assertIn("&lt;B0—lshevism", converted.html)
            self.assertIn("<p>第二段正文。</p>", converted.html)
            self.assertNotIn("相关报道", converted.html)
            self.assertNotIn("fjlib.net", converted.html)
            self.assertNotIn("alert(1)", converted.html)
            self.assertNotIn("繁體", converted.html)
            self.assertNotIn("\u3000\u3000", converted.html)
            self.assertNotIn("<table", converted.html)
            self.assertEqual(converted.assets[0].caption, "新华社记者/摄")

    def test_stage_and_verify_magazine_and_es_sync_compat(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            work = Path(tmp) / "work"
            y2025 = src / "2025"
            (y2025 / "json").mkdir(parents=True)
            (y2025 / "images").mkdir(parents=True)

            cover_bytes = b"\xff\xd8\xff\xe0cover-image-bytes"
            photo_bytes = b"\xff\xd8\xff\xe0photo-image-bytes"
            (y2025 / "images" / "2025-01_01_1.jpg").write_bytes(cover_bytes)
            (y2025 / "images" / "2025-01_02_1.jpg").write_bytes(photo_bytes)

            issue_payload = {
                "year": 2025,
                "issue": 1,
                "toc": [{"title": "2025年第1期《求是》目录"}, {"title": "开篇图片"}, {"title": "空正文文章"}],
                "articles": [
                    {
                        "id": "toc001",
                        "title": "2025年第1期《求是》目录",
                        "author": "",
                        "date": "2025-01-01",
                        "images": ["images/2025-01_01_1.jpg"],
                        "html": '<p><b><img src="images/2025-01_01_1.jpg"></b></p><p>\u3000\u3000<b>目 录</b></p>',
                    },
                    {
                        "id": "art002",
                        "title": "开篇图片",
                        "author": "甲;乙;",
                        "date": "2025-01-01",
                        "images": ["images/2025-01_02_1.jpg"],
                        "html": '<div align="center"><img src="images/2025-01_02_1.jpg"></div>',
                    },
                    {
                        "id": "art003",
                        "title": "空正文文章",
                        "author": "丙",
                        "date": "2025-01-01",
                        "images": [],
                        "html": "",
                    },
                ],
            }
            (y2025 / "json" / "2025-01.json").write_text(json.dumps(issue_payload, ensure_ascii=False), encoding="utf-8")
            # Empty issue must be skipped cleanly and recorded in stage-report.json
            (y2025 / "json" / "2025-02.json").write_text(
                json.dumps({"year": 2025, "issue": 2, "toc": [], "articles": []}, ensure_ascii=False),
                encoding="utf-8",
            )

            brand_cover_bytes = b"\xff\xd8\xff\xe0clean-brand-cover-bytes"
            brand_cover = Path(tmp) / "qiushi-brand.jpg"
            brand_cover.write_bytes(brand_cover_bytes)

            # Without --cover, a dated single-issue cover must not be promoted as dataset coverObject.
            report_no_cover = imt.stage_magazine_text(
                dataset_id="qiushi",
                pub_title="求是",
                publisher="求是杂志社",
                description="《求是》测试",
                source_dir=src,
                work_dir=work,
                workers=1,
            )
            self.assertIsNone(report_no_cover["coverObject"])

            # With explicit --cover, the clean brand cover is written as cover.jpg.jox.
            report = imt.stage_magazine_text(
                dataset_id="qiushi",
                pub_title="求是",
                publisher="求是杂志社",
                description="《求是》测试",
                source_dir=src,
                work_dir=work,
                workers=1,
                cover_path=brand_cover,
            )

            self.assertEqual(report["issuesStaged"], 1)
            self.assertEqual(len(report["issuesSkipped"]), 1)
            self.assertEqual(report["issuesSkipped"][0]["itemKey"], "2025-02")
            self.assertEqual(report["totalArticles"], 3)
            self.assertEqual(report["availableArticles"], 2)
            self.assertEqual(report["missingArticles"], 1)
            self.assertEqual(report["coverObject"], "content/magazines/qiushi/cover.jpg.jox")

            verified = imt.verify_staged(work, dataset_id="qiushi", check_assets=True)
            self.assertTrue(verified["ok"], verified["errors"])
            self.assertEqual(verified["items"], 1)
            self.assertEqual(verified["articles"], 2)
            self.assertEqual(verified["assets"], 2)

            # Verify Canonical compatibility with unified ES sync (`magazine_documents`).
            dataset = json.loads((work / "canonical/magazines/qiushi/dataset.json").read_text(encoding="utf-8"))
            canon_item = json.loads(
                gzip.decompress((work / "canonical/magazines/qiushi/items/2025/2025-01.json.gz").read_bytes())
            )
            self.assertEqual(canon_item["content"]["articles"][1]["authors"], ["甲", "乙"])
            self.assertEqual(canon_item["content"]["articles"][1]["contentState"], "available")
            self.assertEqual(canon_item["content"]["articles"][2]["contentState"], "missing")

            docs = list(magazine_documents(dataset, canon_item, canonical_object="magazines/qiushi/items/2025/2025-01.json.gz"))
            self.assertEqual(len(docs), 1)
            self.assertEqual(docs[0].document["datasetId"], "qiushi")
            self.assertEqual(docs[0].document["itemId"], "qiushi:2025-01")
            self.assertEqual(docs[0].document["date"], "2025-01-01")
            self.assertEqual(docs[0].document["issueYear"], 2025)
            self.assertEqual(docs[0].document["metadata"]["articleId"], "article:toc001")

            # Verify cover sha256 matches explicit brand cover bytes.
            catalog = imt._decode_jox(work / "delivery/catalog.jox", "catalog.jox")
            self.assertEqual(catalog["datasets"][0]["coverSha256"], hashlib.sha256(brand_cover_bytes).hexdigest())

    def test_merge_remote_catalog_preserves_existing_datasets_and_sort_weight_order(self) -> None:
        remote = {
            "formatVersion": "jojo-catalog/1",
            "revision": 100,
            "updatedAt": "2026-12-01T00:00:00Z",
            "datasets": [
                {"datasetId": "rmrb", "type": "newspaper", "title": "人民日报", "sortWeight": 100},
                {"datasetId": "sjzs", "type": "magazine", "title": "世界知识", "sortWeight": 93},
            ],
        }
        local_entry = {
            "datasetId": "qiushi",
            "type": "magazine",
            "title": "求是",
            "sortWeight": 94,
            "coverObject": "content/magazines/qiushi/cover.jpg.jox",
            "capabilities": {"pdf": False, "text": True, "search": True},
        }
        merged = imt.merge_remote_catalog(remote, local_entry, now_ms=200, updated_at="2026-12-20T15:00:00Z")
        self.assertEqual(merged["revision"], 200)
        self.assertEqual([d["datasetId"] for d in merged["datasets"]], ["rmrb", "qiushi", "sjzs"])
        self.assertEqual(merged["datasets"][1]["coverObject"], "content/magazines/qiushi/cover.jpg.jox")
        self.assertEqual(merged["datasets"][1]["capabilities"]["search"], True)


if __name__ == "__main__":
    unittest.main()
