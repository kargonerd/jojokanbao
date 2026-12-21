#!/usr/bin/env python3
"""Bulk importer for text+image magazine JSON archives into JOJO v1 Canonical & Delivery.

Expected input tree (matching the 《求是》 archive layout)::

    <source>/
      <YYYY>/
        json/<YYYY>-<NN>.json   # {"year": 2025, "issue": 1, "toc": [...], "articles": [...]}
        images/<filename>.jpg

Produces standard JOJO v1 Canonical and Delivery artifacts:
- Canonical: ``canonical/magazines/<id>/dataset.json``, ``README.md``,
  ``items/<YYYY>/<itemKey>.json.gz``, ``assets/images/<sha256>.<ext>``,
  and ``data/issues/<YYYY>.jsonl.gz``.
- Delivery: ``delivery/catalog.jox``,
  ``delivery/content/magazines/<id>/index.jox``,
  ``delivery/content/magazines/<id>/cover.<ext>.jox`` (when available),
  ``delivery/content/magazines/<id>/items/<YYYY>/<itemKey>/manifest.jox``,
  ``articles/<opaque>.jox``, and ``assets/<opaque>.<ext>.jox``.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
import gzip
import hashlib
from html import escape as html_escape
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Any
from urllib.parse import quote, urljoin

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "content-pipeline"))
from jojo_format import (  # noqa: E402
    _decode_jox,
    _opaque_name,
    _opaque_name_from_sha256,
    _transform_jox,
    _write_jox,
)

CANONICAL_REPO = "luoxiaozhuang/jojokanbao-dataset"
DEFAULT_REMOTE = os.environ.get("JOJO_DELIVERY_REMOTE", "jojo-b2-s3:jojo-newspaper")
DEFAULT_CDN = "https://blacknews.jojokanbao.cn"
MUTABLE_CACHE = "public, max-age=0, must-revalidate"
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
REPO_ROOT = Path(__file__).resolve().parents[2]
JOX_PROTECT = Path(__file__).resolve().with_name("jox_protect.mjs")
ISSUE_JSON_RE = re.compile(r"^(\d{4})(?:-(\d{1,3})|(\d{2})|-special-(\d{1,2}))\.json$", re.IGNORECASE)
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

VOID_TAGS = {"br", "hr", "img", "col", "input", "meta", "link"}
DROP_SUBTREE_TAGS = {"script", "style", "noscript", "iframe", "head", "title"}
BLOCK_TAGS = {
    "p", "div", "center", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th",
    "figure", "figcaption", "hr", "section", "article", "header", "footer",
}
ALLOWED_SEMANTIC_TAGS = {
    "p", "h1", "h2", "h3", "h4", "h5", "h6",
    "blockquote", "ol", "ul", "li",
    "strong", "em", "sup", "sub", "u", "s", "q",
    "a", "br", "hr", "figure", "figcaption", "span",
    "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col",
}
IMAGE_MIME_BY_EXT = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
EXT_BY_MIME = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


@dataclass
class _Node:
    tag: str  # "#text", "#root", or lowercased HTML tag
    attrs: dict[str, str] = field(default_factory=dict)
    children: list[_Node] = field(default_factory=list)
    text: str = ""


class _TreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = _Node("#root")
        self.stack: list[_Node] = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        # HTML5 auto-close rules for malformed nested <p> or unclosed cells.
        if lower == "p" and self.stack[-1].tag == "p":
            self.stack.pop()
        elif lower in ("td", "th") and self.stack[-1].tag in ("td", "th"):
            self.stack.pop()
        elif lower == "tr" and self.stack[-1].tag in ("td", "th", "tr"):
            while len(self.stack) > 1 and self.stack[-1].tag in ("td", "th", "tr"):
                self.stack.pop()
        elif lower == "li" and self.stack[-1].tag == "li":
            self.stack.pop()

        attr_map = {k.lower(): (v or "") for k, v in attrs if k}
        node = _Node(lower, attrs=attr_map)
        self.stack[-1].children.append(node)
        if lower not in VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        lower = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs if k}
        self.stack[-1].children.append(_Node(lower, attrs=attr_map))

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        for idx in range(len(self.stack) - 1, 0, -1):
            if self.stack[idx].tag == lower:
                del self.stack[idx:]
                break

    def handle_data(self, data: str) -> None:
        if data:
            self.stack[-1].children.append(_Node("#text", text=data))


def strip_scraper_noise(raw_html: str) -> str:
    """Remove known database/portal footer & chrome captured during HTML scraping."""
    if not raw_html:
        return ""
    cleaned = re.split(r"<div\s+id=[\"']news[\"'][^>]*>", raw_html, maxsplit=1, flags=re.IGNORECASE)[0]
    cleaned = re.split(r"<div\s+class=[\"']Bottom[\"'][^>]*>", cleaned, maxsplit=1, flags=re.IGNORECASE)[0]
    cleaned = re.sub(
        r"<a\b[^>]*\bid=[\"']translateLink[\"'][^>]*>.*?</a>",
        "",
        cleaned,
        flags=re.IGNORECASE | re.DOTALL,
    )
    cleaned = re.sub(r"<script\b[^>]*>.*?</script>", "", cleaned, flags=re.IGNORECASE | re.DOTALL)
    cleaned = re.sub(r"<style\b[^>]*>.*?</style>", "", cleaned, flags=re.IGNORECASE | re.DOTALL)
    # Remove malformed stray <input ...> tags observed in OCR-era scrapes while preserving trailing content.
    cleaned = re.sub(r"<input\b[^>]*>", "", cleaned, flags=re.IGNORECASE)
    # Escape OCR typos like `<1978>` or `<B0—lshevism` so HTMLParser keeps literal text.
    cleaned = re.sub(r"<(?=\d|B0\b)", "&lt;", cleaned)
    return cleaned


def _node_text(node: _Node) -> str:
    if node.tag == "#text":
        return node.text
    if node.tag == "br":
        return "\n"
    if node.tag in DROP_SUBTREE_TAGS:
        return ""
    return "".join(_node_text(child) for child in node.children)


def _clean_inline_whitespace(text: str) -> str:
    return re.sub(r"[ \t\r\n\f\v]+", " ", text).strip()


def _is_pic_layout_table(node: _Node) -> _Node | None:
    """Return the sole <td class='pic'> cell if `node` is a 1-cell image/caption layout table."""
    if node.tag != "table":
        return None
    cells: list[_Node] = []

    def collect_cells(cur: _Node) -> None:
        for child in cur.children:
            if child.tag in ("td", "th"):
                cells.append(child)
            elif child.tag in ("thead", "tbody", "tfoot", "tr"):
                collect_cells(child)

    collect_cells(node)
    if len(cells) == 1:
        cell = cells[0]
        classes = set(cell.attrs.get("class", "").lower().split())
        if "pic" in classes:
            return cell
    return None


def _contains_tag(node: _Node, tag_name: str) -> bool:
    if node.tag == tag_name:
        return True
    return any(_contains_tag(child, tag_name) for child in node.children)


def _align_of(node: _Node) -> str | None:
    align = node.attrs.get("align", "").strip().lower()
    if align in ("left", "center", "right"):
        return align
    style = node.attrs.get("style", "")
    match = re.search(r"text-align\s*:\s*(left|center|right)", style, flags=re.IGNORECASE)
    if match:
        return match.group(1).lower()
    if node.tag == "center":
        return "center"
    return None


def _strip_leading_indent_nodes(children: list[_Node]) -> None:
    """Strip leading full-width spaces (\\u3000) and whitespace from the first text node."""
    for child in children:
        if child.tag == "#text":
            stripped = re.sub(r"^[\u3000\u00a0 \t\r\n]+", "", child.text)
            child.text = stripped
            if stripped:
                return
        elif child.tag in ("strong", "em", "span", "u", "s", "q", "a", "sup", "sub"):
            _strip_leading_indent_nodes(child.children)
            if _node_text(child).strip():
                return
        elif child.tag == "br":
            continue
        else:
            return


def _render_inline_nodes(children: list[_Node]) -> str:
    parts: list[str] = []
    for child in children:
        if child.tag == "#text":
            text = child.text.replace("\r\n", "\n").replace("\r", "\n")
            text = re.sub(r"[ \t\n]+", " ", text)
            parts.append(html_escape(text, quote=False))
        elif child.tag in DROP_SUBTREE_TAGS:
            continue
        elif child.tag == "br":
            parts.append("<br>")
        elif child.tag in ("b", "strong"):
            inner = _render_inline_nodes(child.children)
            if inner.strip():
                parts.append(f"<strong>{inner}</strong>")
        elif child.tag in ("i", "em"):
            inner = _render_inline_nodes(child.children)
            if inner.strip():
                parts.append(f"<em>{inner}</em>")
        elif child.tag in ("sup", "sub", "u", "s", "q"):
            inner = _render_inline_nodes(child.children)
            if inner.strip():
                parts.append(f"<{child.tag}>{inner}</{child.tag}>")
        elif child.tag == "a":
            href = child.attrs.get("href", "").strip()
            inner = _render_inline_nodes(child.children)
            if not inner.strip():
                continue
            # Never carry scraped portal/SSO links into canonical content.
            if href and not re.search(r"fjlib\.net|interlibSSO", href, re.IGNORECASE) and re.match(r"^(?:https?:|mailto:|#)", href, re.IGNORECASE):
                parts.append(f'<a href="{html_escape(href, quote=True)}">{inner}</a>')
            else:
                parts.append(inner)
        else:
            parts.append(_render_inline_nodes(child.children))
    return "".join(parts)


@dataclass
class _AssetSpec:
    asset_id: str
    source_path: Path
    media_type: str
    ext: str
    size: int
    sha256: str
    role: str = "content"
    alt: str | None = None
    caption: str | None = None


@dataclass
class ConvertedArticleHtml:
    html: str
    plain_text: str
    asset_refs: list[str]
    assets: list[_AssetSpec]
    warnings: list[str]


def _is_toc_title(title: str) -> bool:
    normalized = re.sub(r"\s+", "", title)
    return normalized in ("本期目录", "目录", "目次") or normalized.endswith("目录")


def convert_article_html(
    raw_html: str,
    *,
    year_dir: Path,
    article_title: str,
    asset_cache: dict[str, tuple[int, str]],
) -> ConvertedArticleHtml:
    """Convert raw scraped magazine HTML into clean ``jojo-semantic-html/1``."""
    cleaned_raw = strip_scraper_noise(raw_html)
    if not cleaned_raw.strip():
        return ConvertedArticleHtml("", "", [], [], [])

    builder = _TreeBuilder()
    builder.feed(cleaned_raw)
    builder.close()

    is_toc = _is_toc_title(article_title)
    assets_by_id: dict[str, _AssetSpec] = {}
    asset_order: list[str] = []
    warnings: list[str] = []

    # Flat stream of semantic blocks: ("figure", {asset_id, role, caption, align}) | ("p", {html, align, role, indent}) | ("raw", html)
    blocks: list[tuple[str, dict[str, Any]]] = []

    def register_image(src: str) -> str | None:
        rel = src.strip().lstrip("/")
        if not rel:
            return None
        resolved = (year_dir / rel).resolve()
        try:
            resolved.relative_to(year_dir.resolve())
        except ValueError:
            warnings.append(f"忽略越界图片路径: {src}")
            return None
        if not resolved.is_file():
            warnings.append(f"缺失图片文件: {src}")
            return None
        cache_key = str(resolved)
        cached = asset_cache.get(cache_key)
        if cached is None:
            raw_bytes = resolved.read_bytes()
            cached = (len(raw_bytes), hashlib.sha256(raw_bytes).hexdigest())
            asset_cache[cache_key] = cached
        size, digest = cached
        ext = resolved.suffix.lower()
        media_type = IMAGE_MIME_BY_EXT.get(ext, "image/jpeg")
        norm_ext = EXT_BY_MIME.get(media_type, ".jpg")
        asset_id = f"asset:image-{digest[:16]}"
        if asset_id not in assets_by_id:
            assets_by_id[asset_id] = _AssetSpec(
                asset_id=asset_id,
                source_path=resolved,
                media_type=media_type,
                ext=norm_ext,
                size=size,
                sha256=digest,
                role="content",
            )
            asset_order.append(asset_id)
        return asset_id

    def emit_paragraph(nodes: list[_Node], *, align: str | None = None, role: str | None = None, indent_none: bool = False) -> None:
        if not nodes:
            return
        _strip_leading_indent_nodes(nodes)
        html = _render_inline_nodes(nodes)
        html = re.sub(r"^(?:<br>\s*)+", "", html)
        html = re.sub(r"(?:\s*<br>)+$", "", html)
        html = html.strip()
        text_check = re.sub(r"<[^>]+>", "", html).strip()
        if not text_check:
            return
        # Clean stray full-width spaces around TOC entries or short centered captions.
        attrs: dict[str, Any] = {"html": html}
        if align:
            attrs["align"] = align
        if role:
            attrs["role"] = role
        if indent_none or is_toc or align in ("center", "right") or role in ("caption", "subheading"):
            attrs["indent"] = "none"
        blocks.append(("p", attrs))

    def emit_data_table(table_node: _Node) -> None:
        rows_html: list[str] = []

        def walk_rows(cur: _Node) -> None:
            for child in cur.children:
                if child.tag in ("thead", "tbody", "tfoot"):
                    walk_rows(child)
                elif child.tag == "tr":
                    cells_html: list[str] = []
                    for cell in child.children:
                        if cell.tag not in ("td", "th"):
                            continue
                        cell_attrs: list[str] = []
                        for attr_name in ("colspan", "rowspan", "scope"):
                            val = cell.attrs.get(attr_name, "").strip()
                            if val:
                                cell_attrs.append(f' {attr_name}="{html_escape(val, quote=True)}"')
                        inner = _render_inline_nodes(cell.children).strip()
                        cells_html.append(f"<{cell.tag}{''.join(cell_attrs)}>{inner}</{cell.tag}>")
                    if cells_html:
                        rows_html.append(f"<tr>{''.join(cells_html)}</tr>")

        walk_rows(table_node)
        if rows_html:
            blocks.append(("raw", {"html": f"<table><tbody>{''.join(rows_html)}</tbody></table>"}))

    def process_children(nodes: list[_Node], *, inherited_align: str | None = None) -> None:
        inline_buf: list[_Node] = []

        def flush_inline() -> None:
            nonlocal inline_buf
            if inline_buf:
                emit_paragraph(inline_buf, align=inherited_align)
                inline_buf = []

        for child in nodes:
            if child.tag in DROP_SUBTREE_TAGS:
                continue
            if child.tag == "img":
                flush_inline()
                asset_id = register_image(child.attrs.get("src", ""))
                if asset_id:
                    blocks.append(("figure", {
                        "asset_id": asset_id,
                        "role": None,
                        "caption": None,
                        "align": inherited_align or "center",
                    }))
                continue

            if child.tag == "table":
                flush_inline()
                pic_cell = _is_pic_layout_table(child)
                if pic_cell is not None:
                    if _contains_tag(pic_cell, "img"):
                        process_children(pic_cell.children, inherited_align=_align_of(pic_cell) or inherited_align)
                    else:
                        caption_text = _clean_inline_whitespace(
                            re.sub(r"^[\u3000\u00a0\s]+", "", _node_text(pic_cell))
                        )
                        if caption_text:
                            if blocks and blocks[-1][0] == "figure" and not blocks[-1][1].get("caption"):
                                blocks[-1][1]["caption"] = caption_text
                                spec = assets_by_id.get(blocks[-1][1]["asset_id"])
                                if spec is not None and not spec.caption:
                                    spec.caption = caption_text
                                    spec.alt = caption_text
                            else:
                                blocks.append(("p", {
                                    "html": html_escape(caption_text, quote=False),
                                    "role": "caption",
                                    "align": "center",
                                    "indent": "none",
                                }))
                else:
                    emit_data_table(child)
                continue

            if child.tag in ("p", "div", "center", "blockquote", "section", "article", "h1", "h2", "h3", "h4", "h5", "h6"):
                flush_inline()
                align = _align_of(child) or inherited_align
                if _contains_tag(child, "img") or _contains_tag(child, "table") or any(
                    sub.tag in ("p", "div", "center", "blockquote", "table", "ul", "ol") for sub in child.children
                ):
                    process_children(child.children, inherited_align=align)
                elif child.tag == "blockquote":
                    inner_nodes = list(child.children)
                    _strip_leading_indent_nodes(inner_nodes)
                    inner_html = _render_inline_nodes(inner_nodes).strip()
                    if re.sub(r"<[^>]+>", "", inner_html).strip():
                        blocks.append(("raw", {"html": f"<blockquote><p>{inner_html}</p></blockquote>"}))
                elif child.tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
                    inner_html = _render_inline_nodes(child.children).strip()
                    if re.sub(r"<[^>]+>", "", inner_html).strip():
                        blocks.append(("raw", {"html": f"<{child.tag}>{inner_html}</{child.tag}>"}))
                else:
                    emit_paragraph(list(child.children), align=align)
                continue

            if child.tag in ("ul", "ol"):
                flush_inline()
                items: list[str] = []
                for li in child.children:
                    if li.tag == "li":
                        inner = _render_inline_nodes(li.children).strip()
                        if re.sub(r"<[^>]+>", "", inner).strip():
                            items.append(f"<li>{inner}</li>")
                if items:
                    blocks.append(("raw", {"html": f"<{child.tag}>{''.join(items)}</{child.tag}>"}))
                continue

            if child.tag == "hr":
                flush_inline()
                blocks.append(("raw", {"html": "<hr>"}))
                continue

            # Inline wrapper (e.g. <b><img ...></b>) containing an image must split cleanly.
            if _contains_tag(child, "img") or _contains_tag(child, "table"):
                flush_inline()
                process_children(child.children, inherited_align=inherited_align)
                continue

            if child.tag == "br" and not inline_buf:
                continue

            inline_buf.append(child)

        flush_inline()

    process_children(builder.root.children)

    rendered_blocks: list[str] = []
    plain_parts: list[str] = []
    for kind, data in blocks:
        if kind == "figure":
            attr_parts = [f'data-asset-id="{html_escape(data["asset_id"], quote=True)}"']
            if data.get("role"):
                attr_parts.append(f'data-role="{html_escape(data["role"], quote=True)}"')
            caption = data.get("caption")
            if caption:
                rendered_blocks.append(
                    f"<figure {' '.join(attr_parts)}><figcaption>{html_escape(caption, quote=False)}</figcaption></figure>"
                )
                plain_parts.append(caption)
            else:
                rendered_blocks.append(f"<figure {' '.join(attr_parts)}></figure>")
        elif kind == "p":
            attr_parts = []
            if data.get("align"):
                attr_parts.append(f'data-align="{data["align"]}"')
            if data.get("role"):
                attr_parts.append(f'data-role="{data["role"]}"')
            if data.get("indent"):
                attr_parts.append(f'data-indent="{data["indent"]}"')
            attr_str = f" {' '.join(attr_parts)}" if attr_parts else ""
            rendered_blocks.append(f"<p{attr_str}>{data['html']}</p>")
            text_line = _clean_inline_whitespace(re.sub(r"<[^>]+>", "", data["html"]))
            if text_line:
                plain_parts.append(text_line)
        else:
            rendered_blocks.append(data["html"])
            text_line = _clean_inline_whitespace(re.sub(r"<[^>]+>", " ", data["html"]))
            if text_line:
                plain_parts.append(text_line)

    final_html = "".join(rendered_blocks)
    plain = "\n".join(plain_parts).strip()
    return ConvertedArticleHtml(
        html=final_html,
        plain_text=plain,
        asset_refs=list(asset_order),
        assets=[assets_by_id[aid] for aid in asset_order],
        warnings=warnings,
    )


def parse_authors(raw_author: Any) -> list[str]:
    if not raw_author:
        return []
    if isinstance(raw_author, list):
        tokens = [str(item).strip() for item in raw_author]
    else:
        tokens = [part.strip() for part in re.split(r"[;；]", str(raw_author))]
    return [token for token in tokens if token]


def parse_iso_date(value: Any) -> str | None:
    text = str(value or "").strip()
    if not ISO_DATE_RE.fullmatch(text):
        return None
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        return None


@dataclass(frozen=True)
class SourceIssueFile:
    year: int
    issue_number: int
    item_key: str
    group_label: str
    issue_label: str
    json_path: Path
    year_dir: Path


def discover_source_issues(source_dir: Path, years_filter: set[int] | None = None) -> list[SourceIssueFile]:
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Source directory does not exist: {source_dir}")
    discovered: dict[str, SourceIssueFile] = {}
    for year_dir in sorted(p for p in source_dir.iterdir() if p.is_dir() and re.fullmatch(r"\d{4}", p.name)):
        year = int(year_dir.name)
        if years_filter is not None and year not in years_filter:
            continue
        json_dir = year_dir / "json"
        if not json_dir.is_dir():
            continue
        for entry in sorted(json_dir.iterdir()):
            if not entry.is_file():
                continue
            match = ISSUE_JSON_RE.fullmatch(entry.name)
            if not match:
                continue
            file_year = int(match.group(1))
            if file_year != year:
                continue
            if match.group(4):
                special_num = int(match.group(4))
                item_key = f"{year}-special-{special_num}"
                issue_number = 90 + special_num
                issue_label = f"增刊{special_num}"
            else:
                issue_number = int(match.group(2) or match.group(3))
                item_key = f"{year}-{issue_number:02d}"
                issue_label = f"第{issue_number}期"
            if item_key in discovered:
                raise ValueError(f"Duplicate issue file for {item_key}: {discovered[item_key].json_path} and {entry}")
            discovered[item_key] = SourceIssueFile(
                year=year,
                issue_number=issue_number,
                item_key=item_key,
                group_label=f"{year}年",
                issue_label=issue_label,
                json_path=entry,
                year_dir=year_dir,
            )
    if not discovered:
        raise ValueError(f"No magazine issue JSON files found under {source_dir}")
    return sorted(discovered.values(), key=lambda row: (row.year, row.issue_number, row.item_key))


def write_json_gz(path: Path, value: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    path.write_bytes(gzip.compress(raw, mtime=0))
    return path


def write_json(path: Path, value: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def _stage_one_issue(task: dict[str, Any]) -> dict[str, Any]:
    """Process one issue JSON in a worker process and write Canonical item + Delivery fragments & manifest."""
    dataset_id: str = task["datasetId"]
    pub_title: str = task["pubTitle"]
    item_key: str = task["itemKey"]
    year: int = task["year"]
    issue_number: int = task["issueNumber"]
    group_label: str = task["groupLabel"]
    issue_label: str = task["issueLabel"]
    json_path = Path(task["jsonPath"])
    year_dir = Path(task["yearDir"])
    canonical_root = Path(task["canonicalRoot"])
    delivery_root = Path(task["deliveryRoot"])
    imported_at: str = task["importedAt"]

    raw_issue = json.loads(json_path.read_text(encoding="utf-8"))
    raw_articles = raw_issue.get("articles") or []
    if not raw_articles:
        return {
            "skipped": True,
            "reason": "empty-articles",
            "itemKey": item_key,
            "year": year,
            "issueNumber": issue_number,
        }

    item_id = f"{dataset_id}:{item_key}"
    issue_title = f"{pub_title} {year}年{issue_label}"
    manifest_dir_key = f"content/magazines/{dataset_id}/items/{year}/{item_key}"
    manifest_key = f"{manifest_dir_key}/manifest.jox"

    published_date: str | None = None
    for row in raw_articles:
        candidate = parse_iso_date(row.get("date"))
        if candidate:
            published_date = candidate
            break

    asset_hash_cache: dict[str, tuple[int, str]] = {}
    issue_assets: dict[str, _AssetSpec] = {}
    issue_asset_order: list[str] = []
    canonical_articles: list[dict[str, Any]] = []
    manifest_articles: list[dict[str, Any]] = []
    warnings: list[str] = []
    total_chars = 0
    available_count = 0
    missing_count = 0

    for order, row in enumerate(raw_articles, start=1):
        source_id = str(row.get("id") or f"idx-{order:03d}").strip()
        article_id = f"article:{source_id}"
        title = str(row.get("title") or f"第{order}篇").strip()
        authors = parse_authors(row.get("author"))
        raw_html = str(row.get("html") or "")

        converted = convert_article_html(
            raw_html,
            year_dir=year_dir,
            article_title=title,
            asset_cache=asset_hash_cache,
        )
        warnings.extend(f"{item_key}/{article_id}: {w}" for w in converted.warnings)

        for spec in converted.assets:
            if spec.asset_id not in issue_assets:
                issue_assets[spec.asset_id] = spec
                issue_asset_order.append(spec.asset_id)
            elif spec.caption and not issue_assets[spec.asset_id].caption:
                issue_assets[spec.asset_id].caption = spec.caption
                issue_assets[spec.asset_id].alt = spec.alt

        char_count = len(re.sub(r"\s+", "", converted.plain_text))
        is_available = char_count > 0 or len(converted.asset_refs) > 0
        content_state = "available" if is_available else "missing"

        canonical_articles.append({
            "id": article_id,
            "order": order,
            "title": title,
            "authors": authors,
            "contentState": content_state,
            "body": {
                "format": "html",
                "profile": "jojo-semantic-html/1",
                "value": converted.html,
            },
            "assetRefs": converted.asset_refs,
        })

        if is_available:
            available_count += 1
            total_chars += char_count
            fragment = {
                "formatVersion": "jojo-fragment/1",
                "itemId": item_id,
                "fragmentId": article_id,
                "type": "article",
                "order": order,
                "title": title,
                "status": "available",
                "body": {
                    "format": "html",
                    "profile": "jojo-semantic-html/1",
                    "value": converted.html,
                },
                "assetRefs": converted.asset_refs,
                "annotations": [],
            }
            opaque = _opaque_name(f"{item_id}:{article_id}".encode("utf-8"))
            rel_obj = f"articles/{opaque}.jox"
            obj_key = f"{manifest_dir_key}/{rel_obj}"
            size, digest = _write_jox(delivery_root / obj_key, obj_key, fragment)
            desc: dict[str, Any] = {
                "id": article_id,
                "order": order,
                "title": title,
                "characterCount": char_count,
                "status": "available",
                "object": rel_obj,
                "size": size,
                "sha256": digest,
            }
            if authors:
                desc["authors"] = authors
            manifest_articles.append(desc)
        else:
            missing_count += 1
            desc = {
                "id": article_id,
                "order": order,
                "title": title,
                "characterCount": 0,
                "status": "missing",
                "object": None,
            }
            if authors:
                desc["authors"] = authors
            manifest_articles.append(desc)

    availability = {
        "text": "available" if available_count > 0 else "missing",
        "pdf": "missing",
    }

    canonical_assets: list[dict[str, Any]] = []
    manifest_assets: list[dict[str, Any]] = []
    jox_asset_tasks: list[dict[str, Any]] = []
    canonical_asset_copies: list[dict[str, str]] = []

    for asset_id in issue_asset_order:
        spec = issue_assets[asset_id]
        canon_rel = f"assets/images/{spec.sha256}{spec.ext}"
        opaque_asset = _opaque_name_from_sha256(spec.sha256)
        deliv_rel = f"assets/{opaque_asset}{spec.ext}.jox"
        deliv_key = f"{manifest_dir_key}/{deliv_rel}"
        deliv_dst = delivery_root / deliv_key

        canonical_asset_copies.append({
            "src": str(spec.source_path),
            "rel": canon_rel,
            "sha256": spec.sha256,
        })
        if not (deliv_dst.is_file() and deliv_dst.stat().st_size == spec.size):
            jox_asset_tasks.append({
                "src": str(spec.source_path),
                "dst": str(deliv_dst),
                "key": deliv_key,
                "expectedSha256": spec.sha256,
            })

        base_asset: dict[str, Any] = {
            "id": spec.asset_id,
            "type": "image",
            "role": spec.role,
            "mediaType": spec.media_type,
            "size": spec.size,
            "sha256": spec.sha256,
        }
        if spec.alt:
            base_asset["alt"] = spec.alt
        if spec.caption:
            base_asset["caption"] = spec.caption

        canonical_assets.append({**base_asset, "path": canon_rel})
        manifest_assets.append({**base_asset, "object": deliv_rel})

    source_sha = hashlib.sha256(json_path.read_bytes()).hexdigest()
    canonical_item = {
        "formatVersion": "jojo-item/1",
        "revision": 1,
        "itemId": item_id,
        "datasetId": dataset_id,
        "type": "magazine",
        "title": issue_title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "availability": availability,
        "identifiers": {"sourceIssueKey": item_key},
        "metadata": {
            "year": year,
            "issueNumber": issue_number,
            "issueLabel": f"{year}年{issue_label}",
            "publishedDate": published_date,
        },
        "content": {
            "schema": "jojo-content/magazine/1",
            "pages": [],
            "articles": canonical_articles,
            "placements": [],
        },
        "assets": canonical_assets,
        "annotations": [],
        "provenance": {
            "source": "magazine-json",
            "sourceId": item_key,
            "sourceFormat": "json-html",
            "sourceSha256": source_sha,
            "importedAt": imported_at,
            "importer": "tools/archive-pdf/import_magazine_text.py",
        },
        "extensions": {},
    }
    canon_item_rel = f"items/{year}/{item_key}.json.gz"
    write_json_gz(canonical_root / canon_item_rel, canonical_item)

    manifest = {
        "formatVersion": "jojo-item-manifest/1",
        "revision": 1,
        "itemId": item_id,
        "datasetId": dataset_id,
        "type": "magazine",
        "title": issue_title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "availability": availability,
        "identifiers": {"sourceIssueKey": item_key},
        "metadata": {
            "year": year,
            "issueNumber": issue_number,
            "issueLabel": f"{year}年{issue_label}",
            "publishedDate": published_date,
        },
        "content": {
            "schema": "jojo-content/magazine/1",
            "pages": [],
            "articles": manifest_articles,
            "placements": [],
        },
        "contentStats": {
            "articleCount": len(manifest_articles),
            "availableArticleCount": available_count,
            "missingArticleCount": missing_count,
            "characterCount": total_chars,
        },
        "assets": manifest_assets,
        "exports": [],
    }
    _write_jox(delivery_root / manifest_key, manifest_key, manifest)

    return {
        "skipped": False,
        "itemId": item_id,
        "itemKey": item_key,
        "year": year,
        "issueNumber": issue_number,
        "groupLabel": group_label,
        "issueLabel": issue_label,
        "title": issue_title,
        "publishedDate": published_date,
        "availability": availability,
        "canonicalPath": canon_item_rel,
        "manifestObject": f"items/{year}/{item_key}/manifest.jox",
        "articleCount": len(manifest_articles),
        "availableArticleCount": available_count,
        "missingArticleCount": missing_count,
        "characterCount": total_chars,
        "assetCount": len(manifest_assets),
        "joxAssetTasks": jox_asset_tasks,
        "canonicalAssetCopies": canonical_asset_copies,
        "warnings": warnings,
    }


def stage_magazine_text(
    *,
    dataset_id: str,
    pub_title: str,
    publisher: str,
    description: str,
    source_dir: Path,
    work_dir: Path,
    workers: int = 8,
    years_filter: set[int] | None = None,
    limit: int | None = None,
    cover_path: Path | None = None,
    default_item_key: str | None = None,
    sort_weight: int = 94,
    search_enabled: bool = False,
    ai_enabled: bool = False,
    skip_canonical_asset_copy: bool = False,
) -> dict[str, Any]:
    issues = discover_source_issues(source_dir, years_filter=years_filter)
    if limit is not None:
        issues = issues[:limit]
    print(f"Discovered {len(issues)} issue JSON files under {source_dir}", flush=True)

    canonical_root = work_dir / "canonical" / "magazines" / dataset_id
    delivery_root = work_dir / "delivery"
    imported_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    tasks = [
        {
            "datasetId": dataset_id,
            "pubTitle": pub_title,
            "itemKey": row.item_key,
            "year": row.year,
            "issueNumber": row.issue_number,
            "groupLabel": row.group_label,
            "issueLabel": row.issue_label,
            "jsonPath": str(row.json_path),
            "yearDir": str(row.year_dir),
            "canonicalRoot": str(canonical_root),
            "deliveryRoot": str(delivery_root),
            "importedAt": imported_at,
        }
        for row in issues
    ]

    results: list[dict[str, Any]] = []
    max_workers = max(1, min(workers, len(tasks)))
    if max_workers == 1:
        for idx, task in enumerate(tasks, 1):
            results.append(_stage_one_issue(task))
            if idx % 100 == 0 or idx == len(tasks):
                print(f"Staged {idx}/{len(tasks)} issues", flush=True)
    else:
        with ProcessPoolExecutor(max_workers=max_workers) as pool:
            futures = {pool.submit(_stage_one_issue, task): task["itemKey"] for task in tasks}
            for idx, future in enumerate(as_completed(futures), 1):
                results.append(future.result())
                if idx % 100 == 0 or idx == len(tasks):
                    print(f"Staged {idx}/{len(tasks)} issues", flush=True)

    skipped_issues = sorted(
        (r for r in results if r["skipped"]),
        key=lambda r: (r["year"], r["issueNumber"], r["itemKey"]),
    )
    built_issues = sorted(
        (r for r in results if not r["skipped"]),
        key=lambda r: (r["year"], r["issueNumber"], r["itemKey"]),
    )
    if not built_issues:
        raise RuntimeError("No readable magazine issues were produced")

    # Collect unique Canonical image copies and Delivery Jox image masking tasks.
    canonical_asset_map: dict[str, str] = {}
    jox_tasks: list[dict[str, Any]] = []
    all_warnings: list[str] = []
    for row in built_issues:
        all_warnings.extend(row["warnings"])
        jox_tasks.extend(row["joxAssetTasks"])
        for copy_item in row["canonicalAssetCopies"]:
            canonical_asset_map.setdefault(copy_item["rel"], copy_item["src"])

    if not skip_canonical_asset_copy:
        for rel, src in canonical_asset_map.items():
            dst = canonical_root / rel
            if not dst.is_file():
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)

    # Dataset-level brand cover must be supplied explicitly via --cover so a single
    # dated issue cover (e.g. "2026·23") is never promoted as the whole journal's cover.
    selected_cover: tuple[Path, str, str] | None = None
    if cover_path is not None:
        raw_cover = cover_path.read_bytes()
        ext = EXT_BY_MIME.get(IMAGE_MIME_BY_EXT.get(cover_path.suffix.lower(), "image/jpeg"), ".jpg")
        selected_cover = (cover_path, hashlib.sha256(raw_cover).hexdigest(), ext)

    cover_object: str | None = None
    cover_sha256: str | None = None
    if selected_cover is not None:
        c_src, c_sha, c_ext = selected_cover
        cover_object = f"content/magazines/{dataset_id}/cover{c_ext}.jox"
        cover_sha256 = c_sha
        cover_dst = delivery_root / cover_object
        jox_tasks.append({
            "src": str(c_src),
            "dst": str(cover_dst),
            "key": cover_object,
            "expectedSha256": c_sha,
        })

    if jox_tasks:
        batch_file = work_dir / "jox_asset_tasks.jsonl"
        batch_file.parent.mkdir(parents=True, exist_ok=True)
        batch_file.write_text(
            "".join(json.dumps(t, ensure_ascii=False) + "\n" for t in jox_tasks),
            encoding="utf-8",
        )
        print(f"Encoding {len(jox_tasks)} Jox image assets with Node workers...", flush=True)
        subprocess.run(
            ["node", str(JOX_PROTECT), "--batch", str(batch_file), "--workers", str(max_workers)],
            check=True,
        )

    min_year = built_issues[0]["year"]
    max_year = built_issues[-1]["year"]
    years_label = f"{min_year} — {max_year}" if min_year != max_year else str(min_year)
    resolved_default_key = default_item_key or built_issues[-1]["itemKey"]
    if not any(row["itemKey"] == resolved_default_key for row in built_issues):
        raise ValueError(f"default_item_key {resolved_default_key!r} is not among staged issues")

    capabilities = {
        "pdf": False,
        "text": True,
        "ebook": False,
        "search": search_enabled,
        "ai": ai_enabled,
    }
    periodical_config = {
        "issueScheme": "group-issue",
        "defaultItemKey": resolved_default_key,
    }
    tags = {"types": ["期刊"]}

    canonical_items_summary: list[dict[str, Any]] = []
    delivery_items_summary: list[dict[str, Any]] = []
    for order, row in enumerate(built_issues, start=1):
        base_summary: dict[str, Any] = {
            "itemId": row["itemId"],
            "itemKey": row["itemKey"],
            "type": "magazine",
            "order": order,
            "title": row["title"],
            "groupLabel": row["groupLabel"],
            "issueLabel": row["issueLabel"],
            "availability": row["availability"],
            "manifestObject": row["manifestObject"],
        }
        if row["publishedDate"]:
            base_summary["publishedDate"] = row["publishedDate"]
        canonical_items_summary.append({**base_summary, "path": row["canonicalPath"]})
        delivery_items_summary.append(base_summary)

    dataset_doc: dict[str, Any] = {
        "formatVersion": "jojo-dataset/1",
        "datasetId": dataset_id,
        "type": "magazine",
        "title": pub_title,
        "language": "zh-CN",
        "publicationStatus": "published",
        "access": "public",
        "aiEnabled": ai_enabled,
        "description": description,
        "publisher": publisher,
        "yearsLabel": years_label,
        "yearRange": [min_year, max_year],
        "sortWeight": sort_weight,
        "tags": tags,
        "capabilities": capabilities,
        "periodical": periodical_config,
        "itemPath": "items/{YYYY}/{itemKey}.json.gz",
        "items": canonical_items_summary,
    }
    write_json(canonical_root / "dataset.json", dataset_doc)
    (canonical_root / "README.md").write_text(
        f"# {pub_title}\n\n"
        f"《{pub_title}》杂志规范化文本与配图数据集（{years_label}，共 {len(built_issues)} 期）。\n\n"
        "- `dataset.json`：期刊数据集索引。\n"
        "- `items/<YYYY>/<itemKey>.json.gz`：每期规范化文章与资源元数据。\n"
        "- `assets/images/`：按 SHA-256 去重的正文插图与封面。\n"
        "- `data/issues/<YYYY>.jsonl.gz`：按年份分片的期级摘要。\n",
        encoding="utf-8",
    )

    by_year: dict[int, list[dict[str, Any]]] = {}
    for row in built_issues:
        by_year.setdefault(row["year"], []).append(row)
    for year, rows in sorted(by_year.items()):
        shard = canonical_root / "data" / "issues" / f"{year}.jsonl.gz"
        shard.parent.mkdir(parents=True, exist_ok=True)
        lines = []
        for row in rows:
            lines.append(json.dumps({
                "publication": pub_title,
                "issueKey": row["itemKey"],
                "date": row["publishedDate"],
                "issue": row["issueNumber"],
                "title": row["title"],
                "articleCount": row["articleCount"],
                "availableArticleCount": row["availableArticleCount"],
                "textStatus": row["availability"]["text"],
                "pdfStatus": row["availability"]["pdf"],
            }, ensure_ascii=False, separators=(",", ":")) + "\n")
        shard.write_bytes(gzip.compress("".join(lines).encode("utf-8"), mtime=0))

    index_key = f"content/magazines/{dataset_id}/index.jox"
    index_doc: dict[str, Any] = {
        "formatVersion": "jojo-delivery-index/1",
        "revision": 1,
        "datasetId": dataset_id,
        "type": "magazine",
        "title": pub_title,
        "language": "zh-CN",
        "description": description,
        "publisher": publisher,
        "yearsLabel": years_label,
        "yearRange": [min_year, max_year],
        "sortWeight": sort_weight,
        "tags": tags,
        "capabilities": capabilities,
        "periodical": periodical_config,
        "aiEnabled": ai_enabled,
        "publicationStatus": "published",
        "access": "public",
        "items": delivery_items_summary,
    }
    if cover_object and cover_sha256:
        index_doc["coverObject"] = cover_object
        index_doc["coverSha256"] = cover_sha256
    _write_jox(delivery_root / index_key, index_key, index_doc)

    catalog_entry: dict[str, Any] = {
        "datasetId": dataset_id,
        "type": "magazine",
        "title": pub_title,
        "language": "zh-CN",
        "description": description,
        "publisher": publisher,
        "yearsLabel": years_label,
        "yearRange": [min_year, max_year],
        "sortWeight": sort_weight,
        "tags": tags,
        "capabilities": capabilities,
        "periodical": periodical_config,
        "itemCount": len(delivery_items_summary),
        "indexObject": index_key,
        "aiEnabled": ai_enabled,
        "publicationStatus": "published",
        "access": "public",
    }
    if cover_object and cover_sha256:
        catalog_entry["coverObject"] = cover_object
        catalog_entry["coverSha256"] = cover_sha256

    catalog_doc = {
        "formatVersion": "jojo-catalog/1",
        "revision": 1,
        "updatedAt": imported_at,
        "datasets": [catalog_entry],
    }
    _write_jox(delivery_root / "catalog.jox", "catalog.jox", catalog_doc)

    report = {
        "datasetId": dataset_id,
        "title": pub_title,
        "yearsLabel": years_label,
        "defaultItemKey": resolved_default_key,
        "coverObject": cover_object,
        "issuesStaged": len(built_issues),
        "issuesSkipped": [{"itemKey": r["itemKey"], "reason": r["reason"]} for r in skipped_issues],
        "totalArticles": sum(r["articleCount"] for r in built_issues),
        "availableArticles": sum(r["availableArticleCount"] for r in built_issues),
        "missingArticles": sum(r["missingArticleCount"] for r in built_issues),
        "totalCharacters": sum(r["characterCount"] for r in built_issues),
        "deliveryAssetRefs": sum(r["assetCount"] for r in built_issues),
        "uniqueCanonicalImages": len(canonical_asset_map),
        "warningCount": len(all_warnings),
        "warnings": all_warnings[:100],
    }
    write_json(work_dir / "stage-report.json", report)
    print(
        f"Stage complete: {report['issuesStaged']} issues "
        f"({report['availableArticles']}/{report['totalArticles']} articles available, "
        f"{report['uniqueCanonicalImages']} unique images, "
        f"{len(skipped_issues)} empty issues skipped, {len(all_warnings)} warnings)",
        flush=True,
    )
    return report


def verify_staged(work_dir: Path, *, dataset_id: str, check_assets: bool = True) -> dict[str, Any]:
    """Decode and integrity-check staged Delivery & Canonical artifacts."""
    delivery_root = work_dir / "delivery"
    canonical_root = work_dir / "canonical" / "magazines" / dataset_id
    errors: list[str] = []

    catalog = _decode_jox(delivery_root / "catalog.jox", "catalog.jox")
    if catalog.get("formatVersion") != "jojo-catalog/1":
        errors.append(f"Unexpected catalog formatVersion: {catalog.get('formatVersion')}")
    entry = next((d for d in catalog.get("datasets", []) if d.get("datasetId") == dataset_id), None)
    if entry is None:
        errors.append(f"catalog.jox missing dataset {dataset_id}")
        return {"ok": False, "errors": errors}

    if entry.get("coverObject"):
        cover_path = delivery_root / entry["coverObject"]
        if not cover_path.is_file():
            errors.append(f"Missing coverObject: {entry['coverObject']}")
        elif check_assets and entry.get("coverSha256"):
            clear_cover = _transform_jox(cover_path.read_bytes(), entry["coverObject"])
            if hashlib.sha256(clear_cover).hexdigest() != entry["coverSha256"]:
                errors.append(f"coverSha256 mismatch for {entry['coverObject']}")

    index_key = entry["indexObject"]
    index_doc = _decode_jox(delivery_root / index_key, index_key)
    if index_doc.get("formatVersion") != "jojo-delivery-index/1":
        errors.append(f"Unexpected index formatVersion: {index_doc.get('formatVersion')}")
    if index_doc.get("datasetId") != dataset_id:
        errors.append(f"Index datasetId mismatch: {index_doc.get('datasetId')}")

    canonical_dataset = json.loads((canonical_root / "dataset.json").read_text(encoding="utf-8"))
    if canonical_dataset.get("datasetId") != dataset_id or canonical_dataset.get("type") != "magazine":
        errors.append("Canonical dataset.json mismatch")

    items = index_doc.get("items") or []
    verified_articles = 0
    verified_assets = 0

    for item_summary in items:
        item_key = item_summary["itemKey"]
        manifest_key = str(Path(index_key).parent.as_posix()) + "/" + item_summary["manifestObject"]
        manifest_path = delivery_root / manifest_key
        if not manifest_path.is_file():
            errors.append(f"Missing manifest: {manifest_key}")
            continue
        manifest = _decode_jox(manifest_path, manifest_key)
        if manifest.get("formatVersion") != "jojo-item-manifest/1":
            errors.append(f"{manifest_key}: invalid formatVersion")
        if manifest.get("itemId") != item_summary["itemId"]:
            errors.append(f"{manifest_key}: itemId mismatch")

        manifest_dir = str(Path(manifest_key).parent.as_posix())
        asset_ids = {a["id"] for a in manifest.get("assets") or []}

        for article in (manifest.get("content") or {}).get("articles") or []:
            if article.get("status") != "available":
                if article.get("object") is not None:
                    errors.append(f"{manifest_key}: non-available article {article['id']} must have object=null")
                continue
            art_key = f"{manifest_dir}/{article['object']}"
            art_path = delivery_root / art_key
            if not art_path.is_file():
                errors.append(f"Missing article fragment: {art_key}")
                continue
            clear_bytes = gzip.decompress(_transform_jox(art_path.read_bytes(), art_key))
            if len(clear_bytes) != article.get("size"):
                errors.append(f"{art_key}: size mismatch")
            if hashlib.sha256(clear_bytes).hexdigest() != article.get("sha256"):
                errors.append(f"{art_key}: sha256 mismatch")
            fragment = json.loads(clear_bytes.decode("utf-8"))
            if fragment.get("formatVersion") != "jojo-fragment/1" or fragment.get("fragmentId") != article["id"]:
                errors.append(f"{art_key}: fragment identity mismatch")
            for ref in fragment.get("assetRefs") or []:
                if ref not in asset_ids:
                    errors.append(f"{art_key}: dangling assetRef {ref}")
            verified_articles += 1

        for asset in manifest.get("assets") or []:
            asset_key = f"{manifest_dir}/{asset['object']}"
            asset_path = delivery_root / asset_key
            if not asset_path.is_file():
                errors.append(f"Missing asset: {asset_key}")
                continue
            if asset_path.stat().st_size != asset["size"]:
                errors.append(f"{asset_key}: size mismatch")
            if check_assets:
                clear = _transform_jox(asset_path.read_bytes(), asset_key)
                if hashlib.sha256(clear).hexdigest() != asset["sha256"]:
                    errors.append(f"{asset_key}: sha256 mismatch")
            verified_assets += 1

        canon_item_path = canonical_root / "items" / item_key[:4] / f"{item_key}.json.gz"
        if not canon_item_path.is_file():
            errors.append(f"Missing canonical item: {canon_item_path}")

    return {
        "ok": len(errors) == 0,
        "datasetId": dataset_id,
        "items": len(items),
        "articles": verified_articles,
        "assets": verified_assets,
        "errors": errors,
    }


def _load_root_env() -> None:
    env_path = REPO_ROOT / ".env"
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


def _rclone_cache_flags(remote: str, cache: str) -> list[str]:
    if not remote.startswith("jojo-b2-native"):
        return ["--metadata", "--metadata-set", f"cache-control={cache}"]
    return [
        "--header-upload",
        f"Cache-Control: {cache}",
        "--header-upload",
        f"X-Bz-Info-b2-cache-control: {quote(cache, safe='')}",
    ]


def _rclone_copy(
    src: Path,
    dst: str,
    *,
    immutable: bool,
    filters: list[str] | None = None,
    transfers: int = 32,
    checkers: int = 64,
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
        "15s",
        "--stats-one-line",
        *_rclone_cache_flags(dst, cache),
        *(["--immutable", "--checksum"] if immutable else ["--ignore-times", "--checksum"]),
        *(filters or []),
    ]
    print("$ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)


def _rclone_copyto(src: Path, dst: str, *, immutable: bool = False) -> None:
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
        *_rclone_cache_flags(dst, cache),
        *(["--immutable", "--checksum"] if immutable else ["--ignore-times"]),
    ]
    print("$ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)


def publish_hf(
    *,
    dataset_id: str,
    work_dir: Path,
    repo: str = CANONICAL_REPO,
    max_ops_per_commit: int = 400,
) -> str:
    """Upload Canonical magazine dataset (items, images, shards, metadata) to Hugging Face."""
    _load_root_env()
    if os.environ.get("all_proxy", "").startswith("socks"):
        del os.environ["all_proxy"]
    if os.environ.get("ALL_PROXY", "").startswith("socks"):
        del os.environ["ALL_PROXY"]
    from huggingface_hub import CommitOperationAdd, HfApi, hf_hub_download

    canonical_root = work_dir / "canonical" / "magazines" / dataset_id
    dataset_doc = json.loads((canonical_root / "dataset.json").read_text(encoding="utf-8"))
    pub_title = str(dataset_doc.get("title") or dataset_id)
    state_path = work_dir / "hf-state.json"
    state: dict[str, Any] = (
        json.loads(state_path.read_text(encoding="utf-8"))
        if state_path.is_file()
        else {"years": {}, "uploadedAssets": []}
    )
    uploaded_assets: set[str] = set(state.get("uploadedAssets") or [])

    # Group items by year and verify all referenced Canonical images exist before committing.
    by_year: dict[str, list[dict[str, Any]]] = {}
    for item_ref in dataset_doc.get("items") or []:
        rel_path = str(item_ref["path"])
        year = rel_path.split("/")[1]
        by_year.setdefault(year, []).append(item_ref)

    for year, refs in sorted(by_year.items()):
        for ref in refs:
            item_path = canonical_root / ref["path"]
            if not item_path.is_file():
                raise FileNotFoundError(f"Missing canonical item: {item_path}")
            item_doc = json.loads(gzip.decompress(item_path.read_bytes()).decode("utf-8"))
            for asset in item_doc.get("assets") or []:
                asset_rel = str(asset["path"])
                asset_path = canonical_root / asset_rel
                if not asset_path.is_file():
                    raise FileNotFoundError(
                        f"Missing canonical image asset {asset_path} "
                        "(re-run stage without --skip-canonical-asset-copy before publish-hf)"
                    )

    api = HfApi(token=os.getenv("HF_TOKEN") or None)

    def commit_with_retry(operations: list[Any], message: str) -> str:
        for attempt in range(1, 5):
            try:
                parent = api.repo_info(repo, repo_type="dataset", expand=["sha"], timeout=30).sha
                commit = api.create_commit(
                    repo,
                    repo_type="dataset",
                    parent_commit=parent,
                    commit_message=message,
                    operations=operations,
                )
                return str(commit.oid)
            except Exception as err:
                if attempt == 4:
                    raise
                print(f"HF commit retry ({attempt}/4) for {message!r}: {err}", file=sys.stderr, flush=True)
                time.sleep(5 * attempt)
        raise RuntimeError("unreachable")

    last_oid = str(state.get("finalCommit") or "")
    for year in sorted(by_year):
        if state["years"].get(year) == "uploaded":
            print(f"HF {year}: already uploaded", flush=True)
            continue

        year_ops: list[Any] = []
        year_new_assets: list[str] = []
        for ref in by_year[year]:
            rel_path = str(ref["path"])
            item_path = canonical_root / rel_path
            year_ops.append(CommitOperationAdd(f"magazines/{dataset_id}/{rel_path}", str(item_path)))
            item_doc = json.loads(gzip.decompress(item_path.read_bytes()).decode("utf-8"))
            for asset in item_doc.get("assets") or []:
                asset_rel = str(asset["path"])
                if asset_rel not in uploaded_assets:
                    uploaded_assets.add(asset_rel)
                    year_new_assets.append(asset_rel)
                    year_ops.append(
                        CommitOperationAdd(
                            f"magazines/{dataset_id}/{asset_rel}",
                            str(canonical_root / asset_rel),
                        )
                    )
        shard = canonical_root / "data" / "issues" / f"{year}.jsonl.gz"
        if shard.is_file():
            year_ops.append(
                CommitOperationAdd(f"magazines/{dataset_id}/data/issues/{year}.jsonl.gz", str(shard))
            )

        # Chunk large years so each HF commit stays compact and fast.
        chunks = [
            year_ops[i : i + max_ops_per_commit]
            for i in range(0, len(year_ops), max_ops_per_commit)
        ]
        for idx, chunk in enumerate(chunks, start=1):
            suffix = f" ({idx}/{len(chunks)})" if len(chunks) > 1 else ""
            last_oid = commit_with_retry(
                chunk,
                f"Import {pub_title} ({dataset_id}) {year} issues and assets{suffix}",
            )
            print(
                f"HF {year}{suffix}: uploaded {len(chunk)} files ({last_oid[:8]})",
                flush=True,
            )

        state["years"][year] = "uploaded"
        state["uploadedAssets"] = sorted(uploaded_assets)
        state["finalCommit"] = last_oid
        write_json(state_path, state)

    if state.get("metadata") != "uploaded":
        operations: list[Any] = [
            CommitOperationAdd(f"magazines/{dataset_id}/dataset.json", str(canonical_root / "dataset.json")),
            CommitOperationAdd(f"magazines/{dataset_id}/README.md", str(canonical_root / "README.md")),
        ]
        bullet = f"- [`{dataset_id}/`]({dataset_id}/)：{pub_title}"
        readme_local = work_dir / "magazines_README.md"
        try:
            parent = api.repo_info(repo, repo_type="dataset", expand=["sha"], timeout=30).sha
            existing_readme = Path(
                hf_hub_download(repo, "magazines/README.md", repo_type="dataset", revision=parent)
            ).read_text(encoding="utf-8")
            if bullet not in existing_readme:
                readme_local.write_text(existing_readme.rstrip() + "\n" + bullet + "\n", encoding="utf-8")
                operations.append(CommitOperationAdd("magazines/README.md", str(readme_local)))
        except Exception:
            readme_local.write_text(f"# 期刊数据集\n\n{bullet}\n", encoding="utf-8")
            operations.append(CommitOperationAdd("magazines/README.md", str(readme_local)))

        last_oid = commit_with_retry(
            operations,
            f"Publish {pub_title} ({dataset_id}) Canonical dataset metadata",
        )
        state["metadata"] = "uploaded"
        state["finalCommit"] = last_oid
        write_json(state_path, state)
        print(f"HF metadata uploaded ({last_oid[:8]})", flush=True)

    return last_oid


def merge_remote_catalog(
    remote_catalog: dict[str, Any],
    local_entry: dict[str, Any],
    *,
    now_ms: int | None = None,
    updated_at: str | None = None,
) -> dict[str, Any]:
    """Merge a staged magazine catalog entry into an existing remote catalog preserving sortWeight ordering."""
    if remote_catalog.get("formatVersion") != "jojo-catalog/1" or not isinstance(remote_catalog.get("datasets"), list):
        raise ValueError("Unexpected remote catalog.jox format")
    dataset_id = str(local_entry["datasetId"])
    datasets = [d for d in remote_catalog["datasets"] if d.get("datasetId") != dataset_id]
    datasets.append(local_entry)
    datasets.sort(
        key=lambda d: (-(d.get("sortWeight") if isinstance(d.get("sortWeight"), (int, float)) else 0), str(d.get("title") or ""))
    )
    current_rev = int(remote_catalog.get("revision") or 0)
    next_rev = max(current_rev + 1, now_ms if now_ms is not None else int(time.time() * 1000))
    return {
        "formatVersion": "jojo-catalog/1",
        "revision": next_rev,
        "updatedAt": updated_at or datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "datasets": datasets,
    }


def publish_b2(
    *,
    dataset_id: str,
    work_dir: Path,
    remote: str | None = None,
    skip_catalog: bool = False,
    catalog_only: bool = False,
    transfers: int = 32,
) -> dict[str, Any]:
    """Upload staged magazine Delivery tree to B2 in immutable-first order and merge into catalog.jox."""
    _load_root_env()
    resolved_remote = (remote or os.environ.get("JOJO_DELIVERY_REMOTE") or DEFAULT_REMOTE).rstrip("/")
    delivery_root = work_dir / "delivery"
    local_catalog = _decode_jox(delivery_root / "catalog.jox", "catalog.jox")
    local_entry = next((d for d in local_catalog.get("datasets", []) if d.get("datasetId") == dataset_id), None)
    if local_entry is None:
        raise RuntimeError(f"Staged catalog.jox does not contain dataset {dataset_id}")

    dataset_rel = f"content/magazines/{dataset_id}"
    items_local = delivery_root / dataset_rel / "items"
    items_remote = f"{resolved_remote}/{dataset_rel}/items"
    index_key = str(local_entry["indexObject"])
    cover_key = local_entry.get("coverObject")

    if not catalog_only:
        print("1/4 Uploading immutable Jox article fragments and image assets...", flush=True)
        _rclone_copy(
            items_local,
            items_remote,
            immutable=True,
            filters=["--filter", "+ **/articles/*.jox", "--filter", "+ **/assets/*.jox", "--filter", "- **"],
            transfers=transfers,
            checkers=max(32, transfers * 2),
        )

        print("2/4 Uploading item manifests...", flush=True)
        _rclone_copy(
            items_local,
            items_remote,
            immutable=False,
            filters=["--filter", "+ **/manifest.jox", "--filter", "- **"],
            transfers=transfers,
            checkers=max(32, transfers * 2),
        )

        if cover_key:
            print(f"3/4 Uploading cover {cover_key} and dataset index {index_key}...", flush=True)
            _rclone_copyto(delivery_root / cover_key, f"{resolved_remote}/{cover_key}", immutable=False)
        else:
            print(f"3/4 Uploading dataset index {index_key}...", flush=True)
        _rclone_copyto(delivery_root / index_key, f"{resolved_remote}/{index_key}", immutable=False)

    merged_revision: int | None = None
    total_datasets: int | None = None
    if not skip_catalog:
        print("4/4 Fetching live catalog.jox and merging dataset entry...", flush=True)
        remote_dir = work_dir / "remote"
        remote_dir.mkdir(parents=True, exist_ok=True)
        remote_catalog_path = remote_dir / "catalog.jox"
        subprocess.run(
            ["rclone", "copyto", f"{resolved_remote}/catalog.jox", str(remote_catalog_path), "--retries", "3"],
            check=True,
        )
        backup_path = remote_dir / f"catalog.backup.{int(time.time())}.jox"
        shutil.copy2(remote_catalog_path, backup_path)
        remote_catalog = _decode_jox(remote_catalog_path, "catalog.jox")
        merged = merge_remote_catalog(remote_catalog, local_entry)
        merged_out = remote_dir / "catalog.merged.jox"
        _write_jox(merged_out, "catalog.jox", merged)
        roundtrip = _decode_jox(merged_out, "catalog.jox")
        if not any(d.get("datasetId") == dataset_id for d in roundtrip["datasets"]):
            raise RuntimeError("Merged catalog round-trip verification failed")
        _rclone_copyto(merged_out, f"{resolved_remote}/catalog.jox", immutable=False)
        merged_revision = int(merged["revision"])
        total_datasets = len(merged["datasets"])
        print(
            f"Catalog updated with {dataset_id} ({total_datasets} datasets, rev {merged_revision})",
            flush=True,
        )

    return {
        "ok": True,
        "datasetId": dataset_id,
        "remote": resolved_remote,
        "catalogUpdated": not skip_catalog,
        "revision": merged_revision,
        "datasets": total_datasets,
    }


def verify_cdn(
    *,
    dataset_id: str,
    work_dir: Path,
    origin: str = DEFAULT_CDN,
    sample_count: int = 10,
) -> dict[str, Any]:
    """Verify published catalog, cover, index, manifests, article fragments, and images through public CDN."""
    import requests

    report = json.loads((work_dir / "stage-report.json").read_text(encoding="utf-8"))
    origin = origin.rstrip("/") + "/"
    with requests.Session() as session:
        session.headers.update({"User-Agent": "JOJO-Verify/1.0"})

        def fetch_jox_bytes(key: str) -> bytes:
            resp = session.get(
                urljoin(origin, key),
                params={"_v": str(int(time.time()))},
                headers={"Cache-Control": "no-cache"},
                timeout=30,
            )
            resp.raise_for_status()
            return _transform_jox(resp.content, key)

        def fetch_jox_json(key: str) -> dict[str, Any]:
            return json.loads(gzip.decompress(fetch_jox_bytes(key)).decode("utf-8"))

        catalog = fetch_jox_json("catalog.jox")
        entry = next((d for d in catalog.get("datasets", []) if d.get("datasetId") == dataset_id), None)
        if entry is None:
            raise RuntimeError(f"CDN catalog.jox does not contain {dataset_id}")

        if entry.get("coverObject") and entry.get("coverSha256"):
            cover_bytes = fetch_jox_bytes(entry["coverObject"])
            if hashlib.sha256(cover_bytes).hexdigest() != entry["coverSha256"]:
                raise RuntimeError(f"CDN cover sha256 mismatch for {entry['coverObject']}")

        index_key = str(entry["indexObject"])
        index_dir = index_key.rsplit("/", 1)[0]
        index = fetch_jox_json(index_key)
        items = index.get("items") or []
        if len(items) != report["issuesStaged"]:
            raise RuntimeError(f"CDN index items {len(items)} != staged {report['issuesStaged']}")

        indices = sorted({
            0,
            len(items) - 1,
            *(i * (len(items) - 1) // max(1, sample_count - 1) for i in range(sample_count)),
        })
        sampled = [items[i] for i in indices]
        for key in ("1988-01", "2025-01", report.get("defaultItemKey")):
            found = next((item for item in items if item.get("itemKey") == key), None)
            if found and found not in sampled:
                sampled.append(found)

        articles_checked = 0
        assets_checked = 0
        for item in sampled:
            manifest_key = f"{index_dir}/{item['manifestObject']}"
            manifest_dir = manifest_key.rsplit("/", 1)[0]
            manifest = fetch_jox_json(manifest_key)
            avail_articles = [a for a in (manifest.get("content") or {}).get("articles") or [] if a.get("status") == "available"]
            if avail_articles:
                art = avail_articles[min(3, len(avail_articles) - 1)]
                art_key = f"{manifest_dir}/{art['object']}"
                clear_art = gzip.decompress(fetch_jox_bytes(art_key))
                if hashlib.sha256(clear_art).hexdigest() != art["sha256"]:
                    raise RuntimeError(f"CDN article sha256 mismatch for {art_key}")
                articles_checked += 1
            assets = manifest.get("assets") or []
            if assets:
                asset = assets[0]
                asset_key = f"{manifest_dir}/{asset['object']}"
                clear_asset = fetch_jox_bytes(asset_key)
                if hashlib.sha256(clear_asset).hexdigest() != asset["sha256"]:
                    raise RuntimeError(f"CDN asset sha256 mismatch for {asset_key}")
                assets_checked += 1

    return {
        "ok": True,
        "datasetId": dataset_id,
        "origin": origin,
        "catalogRevision": catalog.get("revision"),
        "items": len(items),
        "sampledIssues": len(sampled),
        "articlesChecked": articles_checked,
        "assetsChecked": assets_checked,
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Import text+image magazine JSON archive into JOJO v1 Canonical & Delivery")
    sub = parser.add_subparsers(dest="command", required=True)

    stage_p = sub.add_parser("stage", help="Build Canonical + Delivery locally")
    stage_p.add_argument("--dataset-id", required=True)
    stage_p.add_argument("--title", required=True)
    stage_p.add_argument("--publisher", default="")
    stage_p.add_argument("--description", default="")
    stage_p.add_argument("--source", required=True, type=Path)
    stage_p.add_argument("--work", required=True, type=Path)
    stage_p.add_argument("--workers", type=int, default=min(12, os.cpu_count() or 4))
    stage_p.add_argument("--years", default=None, help="Comma-separated years to import (e.g. 1988,2025,2026)")
    stage_p.add_argument("--limit", type=int, default=None)
    stage_p.add_argument("--cover", type=Path, default=None)
    stage_p.add_argument("--default-item-key", default=None)
    stage_p.add_argument("--sort-weight", type=int, default=94)
    stage_p.add_argument("--search-enabled", action="store_true")
    stage_p.add_argument("--ai-enabled", action="store_true")
    stage_p.add_argument("--skip-canonical-asset-copy", action="store_true")

    verify_p = sub.add_parser("verify", help="Verify staged Canonical + Delivery output")
    verify_p.add_argument("--dataset-id", required=True)
    verify_p.add_argument("--work", required=True, type=Path)
    verify_p.add_argument("--skip-asset-hash", action="store_true")

    hf_p = sub.add_parser("publish-hf", help="Upload Canonical magazine tree to Hugging Face")
    hf_p.add_argument("--dataset-id", required=True)
    hf_p.add_argument("--work", required=True, type=Path)
    hf_p.add_argument("--repo", default=CANONICAL_REPO)
    hf_p.add_argument("--max-ops-per-commit", type=int, default=400)

    b2_p = sub.add_parser("publish-b2", help="Upload Delivery tree to B2 and merge catalog.jox")
    b2_p.add_argument("--dataset-id", required=True)
    b2_p.add_argument("--work", required=True, type=Path)
    b2_p.add_argument("--remote", default=None)
    b2_p.add_argument("--skip-catalog", action="store_true")
    b2_p.add_argument("--catalog-only", action="store_true")
    b2_p.add_argument("--transfers", type=int, default=32)

    cdn_p = sub.add_parser("verify-cdn", help="Verify published magazine objects through public CDN")
    cdn_p.add_argument("--dataset-id", required=True)
    cdn_p.add_argument("--work", required=True, type=Path)
    cdn_p.add_argument("--origin", default=DEFAULT_CDN)
    cdn_p.add_argument("--samples", type=int, default=10)

    args = parser.parse_args(argv)
    if args.command == "stage":
        years_filter = (
            {int(y.strip()) for y in args.years.split(",") if y.strip()}
            if args.years
            else None
        )
        stage_magazine_text(
            dataset_id=args.dataset_id,
            pub_title=args.title,
            publisher=args.publisher,
            description=args.description,
            source_dir=args.source,
            work_dir=args.work,
            workers=args.workers,
            years_filter=years_filter,
            limit=args.limit,
            cover_path=args.cover,
            default_item_key=args.default_item_key,
            sort_weight=args.sort_weight,
            search_enabled=args.search_enabled,
            ai_enabled=args.ai_enabled,
            skip_canonical_asset_copy=args.skip_canonical_asset_copy,
        )
    elif args.command == "verify":
        summary = verify_staged(args.work, dataset_id=args.dataset_id, check_assets=not args.skip_asset_hash)
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        if not summary["ok"]:
            sys.exit(1)
    elif args.command == "publish-hf":
        oid = publish_hf(
            dataset_id=args.dataset_id,
            work_dir=args.work,
            repo=args.repo,
            max_ops_per_commit=args.max_ops_per_commit,
        )
        print(json.dumps({"ok": True, "datasetId": args.dataset_id, "commit": oid}, ensure_ascii=False, indent=2))
    elif args.command == "publish-b2":
        summary = publish_b2(
            dataset_id=args.dataset_id,
            work_dir=args.work,
            remote=args.remote,
            skip_catalog=args.skip_catalog,
            catalog_only=args.catalog_only,
            transfers=args.transfers,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    elif args.command == "verify-cdn":
        summary = verify_cdn(
            dataset_id=args.dataset_id,
            work_dir=args.work,
            origin=args.origin,
            sample_count=args.samples,
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
