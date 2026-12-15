import gzip
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "content-pipeline"))

import import_newspaper
from import_newspaper import (
    build_availability,
    discover_source_pdfs,
    load_b2_routes,
    proxy_env,
    rclone_copy_sharded,
    stage_newspaper,
)
from jojo_format import _available_dates, _decode_jox, _transform_jox


class ImportNewspaperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source"
        self.work = self.root / "work"

    def _write_pdf(self, rel: str, payload: bytes = b"%PDF-1.4\n%test\n"):
        path = self.source / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
        return path

    def test_discovers_both_dashed_and_compact_dates(self):
        self._write_pdf("1938/1938-01-25.pdf")
        self._write_pdf("1949/19490621.pdf")
        self._write_pdf("1949/notes.txt", b"ignore")
        self._write_pdf("1950/1949-12-31.pdf")  # wrong year dir -> ignored
        self._write_pdf("2008/20081131.pdf")  # invalid calendar date -> skipped

        found = discover_source_pdfs(self.source)
        self.assertEqual([d for d, _ in found], [date(1938, 1, 25), date(1949, 6, 21)])

    def test_availability_marks_text_missing_and_preserves_pdf_gaps(self):
        avail = build_availability([date(1938, 1, 25), date(1938, 1, 27)])
        self.assertEqual(_available_dates(avail["text"]), set())
        self.assertEqual(_available_dates(avail["pdf"]), {"1938-01-25", "1938-01-27"})
        self.assertEqual(avail["pdf"]["startDate"], "1938-01-25")
        self.assertEqual(avail["pdf"]["endDate"], "1938-01-27")

    def test_stage_produces_matching_canonical_and_delivery(self):
        pdf_a = b"%PDF-1.4\nissue-a\n" + b"A" * 200
        pdf_b = b"%PDF-1.4\nissue-b\n" + b"B" * 200
        self._write_pdf("1938/1938-01-25.pdf", pdf_a)
        self._write_pdf("1976/1976-09-10.pdf", pdf_b)

        summary = stage_newspaper(
            dataset_id="whb",
            pub_title="文汇报",
            description="《文汇报》整期 PDF 数据集",
            source_dir=self.source,
            work_dir=self.work,
            workers=2,
            skip_linearize=True,
        )

        self.assertEqual(summary["count"], 2)
        self.assertEqual(summary["startDate"], "1938-01-25")
        self.assertEqual(summary["endDate"], "1976-09-10")

        canon_root = self.work / "canonical" / "newspapers" / "whb"
        dataset = json.loads((canon_root / "dataset.json").read_text(encoding="utf-8"))
        self.assertEqual(dataset["datasetId"], "whb")
        self.assertEqual(dataset["type"], "newspaper")
        self.assertEqual(_available_dates(dataset["availability"]["pdf"]), {"1938-01-25", "1976-09-10"})
        self.assertEqual(_available_dates(dataset["availability"]["text"]), set())

        item = json.loads(gzip.decompress((canon_root / "items/1976/09/1976-09-10.json.gz").read_bytes()))
        self.assertEqual(item["itemId"], "whb:1976-09-10")
        self.assertEqual(item["title"], "文汇报 1976年9月10日")
        self.assertEqual(item["assets"][0]["path"], "assets/pdfs/1976/09/1976-09-10.pdf")

        shard = gzip.decompress((canon_root / "data/issues/1976.jsonl.gz").read_bytes()).decode("utf-8").strip()
        shard_obj = json.loads(shard)
        self.assertEqual(shard_obj["issueKey"], "1976-09-10")
        self.assertTrue(shard_obj["pdf"].endswith("/newspapers/whb/assets/pdfs/1976/09/1976-09-10.pdf"))

        delivery_root = self.work / "delivery"
        index = _decode_jox(delivery_root / "content/newspapers/whb/index.jox", "content/newspapers/whb/index.jox")
        self.assertEqual(index["datasetId"], "whb")
        self.assertEqual(index["itemPath"], "items/{YYYY}/{MM}/{YYYY-MM-DD}/manifest.jox")

        manifest_key = "content/newspapers/whb/items/1976/09/1976-09-10/manifest.jox"
        manifest = _decode_jox(delivery_root / manifest_key, manifest_key)
        asset_rel = manifest["assets"][0]["object"]
        asset_key = manifest_key.removesuffix("manifest.jox") + asset_rel
        decoded_pdf = _transform_jox((delivery_root / asset_key).read_bytes(), asset_key)
        self.assertEqual(decoded_pdf, pdf_b)

    def test_load_b2_routes_and_sharded_retry_on_healthy_route(self):
        routes_path = self.root / "routes.json"
        routes_path.write_text(json.dumps({
            "routes": [
                {"id": "node-001", "proxy": "http://127.0.0.1:19001"},
                {"id": "node-002", "proxy": "http://127.0.0.1:19002"},
            ]
        }), encoding="utf-8")
        routes = load_b2_routes(routes_path)
        self.assertEqual(len(routes), 2)

        with mock.patch.dict(os.environ, {"all_proxy": "socks5://127.0.0.1:7890", "HTTPS_PROXY": "http://127.0.0.1:7890"}):
            env = proxy_env("http://127.0.0.1:19001")
            self.assertNotIn("all_proxy", env)
            self.assertEqual(env["HTTPS_PROXY"], "http://127.0.0.1:19001")

        calls = []

        def fake_rclone_copy(src, dst, *, immutable, transfers, checkers, extra_args, env):
            proxy = env["HTTPS_PROXY"]
            shard = Path(extra_args[extra_args.index("--files-from") + 1]).read_text(encoding="utf-8").splitlines()
            calls.append((proxy, shard))
            if proxy == "http://127.0.0.1:19001" and len(calls) <= 2:
                raise RuntimeError("simulated node failure")

        with mock.patch.object(import_newspaper, "rclone_copy", side_effect=fake_rclone_copy):
            rclone_copy_sharded(
                self.root,
                "remote:bucket/items",
                rel_paths=["a.pdf.jox", "b.pdf.jox", "c.pdf.jox"],
                routes=routes,
                work_dir=self.work,
                stage_name="pdfs",
                immutable=True,
                transfers_per_route=4,
            )

        # Round 1 splits across both; node-001 fails ["a.pdf.jox", "c.pdf.jox"], round 2 retries them on node-002.
        retried = [files for proxy, files in calls if proxy == "http://127.0.0.1:19002"]
        self.assertEqual(retried, [["b.pdf.jox"], ["a.pdf.jox", "c.pdf.jox"]])


if __name__ == "__main__":
    unittest.main()
