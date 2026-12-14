# Reader Search · Tencent SCF

This directory is the currently deployed JOJO Reader search runtime. It remains
independent from the new FastAPI backend so moving source code does not change
its Flask routes, CORS behavior, or Tencent SCF deployment contract.

## Unified content search

`POST /content/search` is the only search route. It serves Reader and Agent
queries over JOJO books, newspapers and magazines from the unified content
index. Configure that cluster with:

```powershell
$env:CONTENT_ELASTICSEARCH_URL="https://your-new-content-es-endpoint"
$env:CONTENT_ELASTICSEARCH_USERNAME="elastic"
$env:CONTENT_ELASTICSEARCH_PASSWORD="..."
$env:CONTENT_ELASTICSEARCH_INDEX="jojo-content-v1"
```

Tencent ES Serverless is append-only. The unified synchronizer writes stable
logical document IDs and does not use a release selector. Until all four
`CONTENT_ELASTICSEARCH_*` values are configured, `/content/search` fails closed
with HTTP 503.

The legacy `GET /search` route and its `jojo-67f10bu8` index have been retired:
every client (Web, desktop, mobile) now calls `/content/search`.

`datasetId` and `itemId` are top-level keyword fields used for exact scope
filtering. The unified endpoint returns the business fields from the strict
JOJO Search mapping, including the optional integer `issueYear` for documents
with `type: "magazine"`. Add `issueYear` as an `integer` to an existing
index mapping before syncing magazines. Existing documents can omit it.

When both `startDate` and `endDate` are supplied, documents with a `date`
are filtered by the inclusive date range. Magazines without a `date` match
when `issueYear` falls between the two endpoint years, inclusive.
`timeAsc` and `timeDesc` sort by `issueYear` then `date` for requests with
`types: ["magazine"]`. Other requests sort by `date` then `issueYear`.
Both then sort by `itemId`. All three fields use the requested direction,
with missing dates and years last. Descending relevance is the final tie-breaker.

Set the optional `CONTENT_SEARCH_EXPLICIT_DATASETS` to a comma-separated
list of dataset IDs (for example, `hq`) to keep those datasets out of searches
from older clients that do not scope requests. The setting defaults to empty.
Requests with a non-empty `datasetIds` filter can search any dataset they
name, including those listed in this setting.

### Search revision state

Reader Search supports append-only repairs without Elasticsearch update/delete
operations. The SCF runtime reads one plain JSON object from private COS and
adds one `must_not.ids` filter to each search request:

```json
{"excludedIds":{"jojo-content-v1":["superseded-document-id"]}}
```

- a repair excludes the superseded document ID;
- a deletion excludes the superseded document ID and its new tombstone ID.

The file is cached in each warm SCF instance. After 60 seconds the runtime uses
COS `HEAD Object` to compare ETags and downloads it only when changed. A refresh
failure keeps the last good state; a cold start without any readable state
fails closed with HTTP 503.

Configure the function with the bucket, region, and one fixed object key:

```powershell
$env:SEARCH_STATE_COS_BUCKET="private-bucket-1250000000"
$env:SEARCH_STATE_COS_REGION="ap-beijing"
$env:SEARCH_STATE_COS_KEY="runtime/search/search-state.json"
```

Bind an SCF execution role with `cos:HeadObject` and `cos:GetObject` restricted
to that object. SCF supplies temporary credentials through its built-in
`TENCENTCLOUD_*` environment variables, so permanent COS keys are not stored in
the function configuration. Package `cos-python-sdk-v5` with the function;
the Python 3.9 Web runtime does not expose it on `PYTHONPATH` consistently.

The local migration history remains auditable but is never deployed with SCF.
The repair workbench publishes automatically after each successful repair. The
CLI below is the recovery/manual path. It downloads the current object first
and unions old exclusions with local applied migrations, so another workstation
cannot erase earlier repair state:

```powershell
python tools/jojo-admin/server/publish_search_state.py `
  --index jojo-content-v1 `
  --bucket private-bucket-1250000000 `
  --region ap-beijing
```

## Deploying search code

`deploy.py` is the only supported SCF code-release path. It builds a clean zip
with pinned dependencies, normalizes `scf_bootstrap` to Linux line endings,
submits the small package directly to the SCF API, waits for the function to
become Active, and verifies `/health`. Local profile-based deployments retain
the temporary private-COS fallback. The health response exposes the Git commit
and source fingerprint that are actually running.

Build locally without changing cloud state:

```powershell
python infrastructure/tencent-scf/search/deploy.py --build-only
```

Deploy and verify staging:

```powershell
python infrastructure/tencent-scf/search/deploy.py --target staging
```

Production refuses to deploy unless staging is healthy and is running the same
source fingerprint. The production flag must also be explicit:

```powershell
python infrastructure/tencent-scf/search/deploy.py `
  --target production `
  --confirm-production
```

Normal production releases are tag-driven. After the change is merged into
`master`, create and push an annotated `search-v*` tag:

```powershell
git switch master
git pull --ff-only
git tag -a search-v2026.08.30.1 -m "Release Reader Search"
git push origin search-v2026.08.30.1
```

`.github/workflows/release-search.yml` rejects tags whose commit is not already
in `master`, deploys and verifies staging first, and then automatically deploys
production. The dedicated GitHub Environments keep staging and production
deployment history separate but do not require manual approval. Configure the
repository's long-lived `COS_SECRET_ID` and `COS_SECRET_KEY` secrets. The
corresponding Tencent CAM identity must be limited to the `jojo-search`
deployment bucket and the two Reader Search SCF functions, including the SCF
read/update actions used by `deploy.py`.

GitHub Actions uses the Tencent Cloud Python SDK with repository secrets. Local
profile-based fallback calls the authenticated `tccli`; neither mode stores
Tencent credentials in the repository. `UpdateFunctionCode` preserves the
function's environment and network configuration.

## Function logging (CLS)

Production (`flask_jojo_search`) ships its function logs to CLS so failed
searches can be investigated after the fact. The topic
`flask-jojo-search` (logset `SCF_logset_lsaUPRwQ`, ap-beijing) keeps 30 days
of hot storage with a full-text index. The app only logs at WARN/ERROR level
(ES timeouts, query failures, search-state unavailability); successful searches
produce no log entries, so an empty topic is expected while the service is
healthy. Retrieval is by time range:

```bash
tccli cls SearchLog --region ap-beijing --From <epoch-seconds> --To <epoch-seconds> \
  --TopicId a5a9eb17-9dab-4bd0-938c-8b1f6eb89e7a --Limit 20 --output json
```

Staging (`flask_jojo_search_staging`) is not bound to CLS. The function timeout
is 15s and memory is 128MB; an ES stall surfaces to clients as a 5xx within
that window and lands in this topic as an error entry.
