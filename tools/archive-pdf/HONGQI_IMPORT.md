# 《红旗》Canonical 正文补全

`import_hongqi_articles.py` 使用 Python 3.10+ 标准库，以只读方式打开
`hongqi-archive` 的 `v0.2.0` SQLite。输入是既有 `hq` 杂志的
`dataset.json` 和 `items/<year>/<yyyyNN>.json.gz`。线上 Canonical 前缀为
`newspapers/hq`，本地目录的上级不限。导入更新已有 Item 和索引中的正文可用性。
PDF 资产、标识符、Manifest 引用和未匹配的 Item 原样保留。

普通期按年和期序精确匹配。连续两期的合刊只在首期写入正文，末期键记录在
`extensions.hongqiArchive.issueAliases`。源期序 101、102 分别映射至 91、92。
`196222` 和 `196223` 缺失时，报告列出原期和文章。原刊发刊日期沿用
Canonical 中的已有值，未知日期为 `null`。每篇文章的源 ID、扫描资源、物理
PDF 页码、印刷页码及别名保存在 `extensions.hongqiArchive.articles`。
`provenance.hongqiArchive` 记录来源、数据标签、数据库哈希及 OCR 免责声明。

## 下载和演练

从 [hongqi-archive v0.2.0 Release](https://github.com/Oranger579/hongqi-archive/releases/tag/v0.2.0)
下载数据库 ZIP 和同名 `.sha256`。在代码仓库之外新建工作目录，从仓库根目录运行以下命令。
SQLite、导入产物和报告都保存在工作目录。

```bash
export HQ_WORK=/path/to/hq-import
export HF_REPO=luoxiaozhuang/jojokanbao-dataset
(
  cd "$HQ_WORK" &&
  sha256sum -c hongqi-archive-db-v0.2.0.zip.sha256 &&
  unzip hongqi-archive-db-v0.2.0.zip redflag.sqlite3
)
export HQ_SQLITE_SHA=7c3f46a1744bbcf16e59f95755d3db9f09505eda43688e3bc5995aee7e22def6

# 需要 huggingface_hub 及 HF CLI 登录或 HF_TOKEN。
export HF_BASE="$(python3 -c 'import os; from huggingface_hub import HfApi; print(HfApi().repo_info(os.environ["HF_REPO"], repo_type="dataset", revision="main").sha)')"
hf download "$HF_REPO" --repo-type dataset --revision "${HF_BASE:?}" \
  --include "newspapers/hq/dataset.json" --include "newspapers/hq/items/*" \
  --local-dir "$HQ_WORK/base"

python3 tools/archive-pdf/import_hongqi_articles.py \
  --sqlite "$HQ_WORK/redflag.sqlite3" --expected-sha256 "$HQ_SQLITE_SHA" \
  --canonical-dir "$HQ_WORK/base/newspapers/hq" \
  --dry-run --report "$HQ_WORK/dry-run.json"
```

`--expected-sha256` 校验解包后的数据库。`--dry-run` 或省略 `--output-dir`
时只生成报告。省略 `--report` 时将报告打印到标准输出。

本版预期读取 3,005 条文章记录、288 个资源、286 个期号。544 期基线应匹配
284 个首期键，`196222` 和 `196223` 分别有 6 和 9 条未匹配记录。默认归并
25 条重复或异版记录后生成 2,965 个文章条目，其中 2 个条目正文为空且源页码倒序，
状态为 `missing`。对这 284 期的已核验快照，默认运行即可让 2,963 篇可用文章中的
**2,936 篇（99.09%）**直达原刊 `#page-N`。其余 27 篇保留正文：

- `195813` 的 12 篇来自异版，未建立可靠页序。
- `195902` 的 8 篇均未完整落在已核验的连续对齐区间内。
- `196124` 的 1 篇为彩色版独有，目标 PDF 使用黑白版。
- `197012`、`197113`、`197212`、`197312`、`197412` 和 `197512` 各有
  1 篇卷尾年度总目录，超出已核验的对齐区间。

核对 `unmatchedIssues`、`collisions`、`missingArticles` 及 `unplacedArticles` 后再发布。

## 页码和异版配置

`hongqi_verified_page_map.json` 收录 284 期的逐页核验结果。只有 SQLite 文件的
SHA-256 匹配 `sqliteSha256`，且当期 Canonical `issue-pdf` 资产的 `sha256`
匹配 `pdfSha256`，才启用该期内置规则。默认无需传入 `--page-map`。
文章的完整范围必须落在同一核验区间，并满足该期的资源限定。哈希不匹配时，
默认只导入正文。页码从 1 开始，偏移量等于目标 PDF 页码减去源 PDF 页码。

核对目标扫描的物理页和总页数后，可用 `--page-map` 显式覆写内置定位，传入以下结构。
配置按期、资源、期内单篇、资源内单篇的顺序覆盖。单篇键是源
`article_id`，`start` 和 `end` 是目标 PDF 的包含式页码。
`offset`、绝对页码或 `unverified: false` 显式确认相应映射。
`pageCount` 也可由目标 PDF 资产的同名字段提供。没有可信总页数、
标记待核验或超出范围的文章保留正文，相关原因写入报告。
空正文或源页码倒序的目录条目保留为 `missing`，且无 `placements`。

```json
{
  "items": {
    "195801": {"offset": 0, "pageCount": 51}
  },
  "resources": {
    "a13a4008-5f3a-4f1d-8e0b-940a1c633cd5": {
      "articles": {
        "示例文章ID": {"start": 3, "end": 5},
        "待核验文章ID": {"unverified": true}
      }
    }
  }
}
```

Canonical 的 `pages[].order` 是物理 PDF 页序。`pages[].number` 只记录有
来源依据且无冲突的印刷页号，通常来自同页文章的起页。`articles[].printedPage`
保留来源给出的印刷起页，即使该文章暂时没有 PDF 定位。

首次建索引可直接运行 `es_sync.py`。已同步入 ES 的文章后续补齐页码时，文档
逻辑 ID 保持稳定，重跑 `es_sync.py` 会报告业务字段变更冲突。发布新的 Canonical 后，
通过现有的 `es_repair.py` 修订流程修订受影响的文档，或重建隔离索引后切换查询入口。
验收时从旧文章的搜索结果打开原刊，检查新的 `#page-N` 是否落在预期物理页。

`197507` 的已知相同扫描在文章字段逐项一致时自动归并为一份。默认以黑白版
`bac0bd32-9bae-4719-8f7e-9cd2bd3bb269` 为 `196124` 的主要资源。
按题名、署名和原始起页归并同文，保留彩色版独有正文。异版独有文章需要资源级或
单篇映射才能建立跳页定位。未配置的冲突会停止写入，并列入 `unresolvedCollisions`。
`--collision-policy` 接受以期键为键的 JSON，例如以下配置仅保留主扫描中的文章。

```json
{
  "196124": {
    "primaryResourceId": "bac0bd32-9bae-4719-8f7e-9cd2bd3bb269",
    "keepAlternateArticles": false
  }
}
```

## 补全与发布 Hugging Face Dataset

保留演练基线，写入一个独立目录。通过 `--page-map` 和
`--collision-policy` 为演练和正式导入传入同一配置。已有非空输出目录用作续跑
快照，切换基线时使用新的输出路径。也可将 `--output-dir` 指向输入目录原地补全。
本地写入按文件原子替换，先写 Item，再写 Dataset。重跑时只有实际变化的文件会更新。

```bash
python3 tools/archive-pdf/import_hongqi_articles.py \
  --sqlite "$HQ_WORK/redflag.sqlite3" --expected-sha256 "$HQ_SQLITE_SHA" \
  --canonical-dir "$HQ_WORK/base/newspapers/hq" \
  --output-dir "$HQ_WORK/staged" --report "$HQ_WORK/import.json"
```

在同一个 HF commit 中发布报告列出的 Item 和有变化的 Dataset。保留基线和
发布 SHA 供回滚。以下函数也用于恢复相同文件。HF 通过 `parent_commit`
检查并发更新，遇到冲突时从新基线重新演练。

```bash
hq_commit() {
  python3 - "$@" <<'PY'
import json, os, sys
from pathlib import Path
from huggingface_hub import CommitOperationAdd, HfApi

local, parent, message = sys.argv[1:]
report = json.loads((Path(os.environ["HQ_WORK"]) / "import.json").read_text())
if report["dryRun"] or report["unresolvedCollisions"]:
    raise SystemExit("需要正式导入报告")
paths = [f"items/{key[:4]}/{key}.json.gz" for key in report["changedItems"]]
if report["datasetChanged"]:
    paths.append("dataset.json")
if not paths:
    raise SystemExit("没有待发布的改动")
commit = HfApi().create_commit(
    os.environ["HF_REPO"], repo_type="dataset", revision="main", parent_commit=parent,
    commit_message=message,
    operations=[CommitOperationAdd(f"newspapers/hq/{path}", Path(local) / path) for path in paths],
)
print(commit.oid)
PY
}

export HF_PUBLISHED="$(hq_commit "$HQ_WORK/staged" "${HF_BASE:?}" "补全红旗杂志 Canonical 正文")"
```

## ES 验收和回滚

使用支持 `magazine` 的 `es_sync.py` 与对应的 ES mapping。同步任务从 HF
commit 读取 Canonical，先核对演练计数，再写入已配置的目标索引。若用新索引
替换现有索引，先按当前索引配置补齐其它文档，再切换查询入口。

```bash
python3 tools/jojo-admin/server/es_sync.py --types magazine --publication hq \
  --revision "${HF_PUBLISHED:?}" --dry-run
python3 tools/jojo-admin/server/es_sync.py --types magazine --publication hq \
  --revision "${HF_PUBLISHED:?}" --index "${HQ_ES_INDEX:?}"
```

核对 ES 文档数与报告的 `availableArticles`，抽查普通期、合刊、增刊及
`196124`。确认合刊末期键没有重复正文，缺失正文未索引，已核验起页能打开
原刊对应物理页，待核验的文章没有跳页锚点。检查 1977–1988 年原刊 PDF 仍可读。
此工具的发布范围是 HF Canonical。网站检索入口由支持杂志的 ES 同步和客户端提供。

回滚时先切回已保留的上一版索引或恢复上一版读端配置，再用原基线恢复本次发布修改的
HF 文件。以下命令适用于 HF 的当前头仍是本次发布的情况。如果已有后续提交，先比对
上述路径的后续改动，依据当前头创建保留这些改动的恢复 commit。若目标索引原地写入过，
使用回滚后的 Canonical 重建目标索引并切换查询入口。ES 的追加写入不会移除已发布文档。

```bash
hq_commit "$HQ_WORK/base/newspapers/hq" "${HF_PUBLISHED:?}" "恢复红旗 Canonical 发布前版本"
```
