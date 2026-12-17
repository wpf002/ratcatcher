# Market analysis

Researched December 2026. Vendor numbers are vendor claims unless a source says otherwise.

## The problem

Log volume grows faster than budgets. Teams either keep logs in an indexed store (fast search, high cost) or push them to cold object storage (cheap, but searching means rehydrating or scanning). Every product below sits somewhere on that trade-off.

Ratcatcher's claim is that the trade-off is smaller than people assume: a file packed 20x or more can still be searched in place, because a search phrase is matched against line patterns first and only the columns that could hold the rest get opened.

## Competitors

| Product | Kind | How it stores logs | Search on cold data | Compression claim | Price signal |
|---|---|---|---|---|---|
| YScope CLP | Open source, plus hosted product | Splits lines into templates and variables, then compresses | Yes, without full decompression | 2x general-purpose compressors; 169x on Uber's logs ([Uber](https://www.uber.com/blog/reducing-logging-cost-by-two-orders-of-magnitude-using-clp), [InfoQ](https://www.infoq.com/news/2022/11/uber-compressed-log-processor)) | Not public |
| Grafana Loki | Open source and Grafana Cloud | Indexes labels only, chunks compressed | Scans chunks for content | Not a headline claim; storage cost is the pitch | Usage based |
| Elasticsearch LogsDB | Index mode in Elastic | Drops the stored `_source` copy, columnar doc values | Fully indexed | Up to 75% smaller index ([Elastic](https://www.elastic.co/observability-labs/blog/elasticsearch-logsdb-storage-evolution)) | Resource based |
| ClickHouse | Columnar database | Columns with per-column codecs | SQL over compressed parts | About 14x expected for logs ([ClickHouse](https://clickhouse.com/blog/cost-predictable-logging-with-clickhouse-vs-datadog-elastic-stack)) | Usage based |
| Datadog Flex Logs | SaaS tier | Managed | Searchable without rehydration | Not disclosed | $0.05 per million events per month for Flex storage, $1.70 for standard 15-day indexing ([Datadog](https://www.datadoghq.com/pricing/)) |
| Cribl Lake | Managed lake | Object storage, compressed | Cribl Search, pay per query | Up to 15x on some sources ([Cribl](https://cribl.io/blog/5-ways-to-slash-storage-costs/)) | 0.05 credits per GB stored, $1 per credit, billed on compressed size ([Cribl](https://cribl.io/pricing/lake)) |
| Hydrolix | Streaming lake | Columnar on object storage | Yes | 20x to 50x ([The New Stack](https://thenewstack.io/hydrolix-takes-on-skyrocketing-log-data-bills/)) | Usage based |
| Axiom | SaaS event store | Columnar | Yes | 95%+ (about 20x) ([Axiom](https://axiom.co/use-cases/log-management)) | Usage based |

## What we measured

From the repo's own benchmark (README), packed bytes on public datasets:

| File | zstd -19 | xz -9e | Ratcatcher `--max` | vs zstd -19 |
|---|---|---|---|---|
| nginx log, 7.0 MB | 263,460 | 238,488 | 211,266 | 20% smaller |
| HDFS log, 20.8 MB | 1,114,736 | 978,764 | 664,467 | 40% smaller |
| 16 systems mixed, 4.5 MB | 331,457 | 303,960 | 236,561 | 29% smaller |
| Apache log, 2.4 MB | 126,798 | 118,072 | 118,680 | 6% smaller, xz wins |

On a synthetic 28.9 MB service log uploaded through the v1 app, Ratcatcher packed to 1.20 MB (24x) against 5.67 MB for gzip -9 and 3.19 MB for zstd -19. Packing took 1.0 s, zstd -19 took 11.9 s. Search for a rare phrase read 1.3% of the data and answered in 12 ms. That file is generated and more regular than production logs, so treat it as an upper bound.

Real production logs from [LogHub](https://zenodo.org/records/8196385), packed at the default level on a 10-core Apple Silicon laptop. All five unpack byte-identical to the originals. Weissman uses gzip -9 as the baseline, as in the show. Times are the best of two runs with nothing else packing, and gzip ran alone. Files over one 32 MB block pack their blocks on up to four worker threads, so SSH.log and openstack_normal2.log use more than one core. gzip -9 uses one.

| File | Raw | Ratcatcher | gzip -9 | zstd -19 | vs zstd -19 | Pack | gzip time | Weissman |
|---|---|---|---|---|---|---|---|---|
| SSH.log | 73.4 MB | 88x | 16.9x | 24.6x | 3.6x smaller | 1.60 s | 0.75 s | 4.70 |
| HealthApp.log | 23.5 MB | 55x | 11.0x | 16.4x | 3.3x smaller | 1.21 s | 0.28 s | 3.95 |
| Zookeeper.log | 10.4 MB | 136x | 26.0x | 39.0x | 3.5x smaller | 0.38 s | 0.09 s | 3.96 |
| openstack_normal2.log | 40.5 MB | 30x | 12.9x | 16.7x | 1.8x smaller | 1.45 s | 0.21 s | 1.69 |
| Apache.log | 5.1 MB | 52x | 21.4x | 28.8x | 1.8x smaller | 0.25 s | 0.04 s | 1.63 |
| All five | 153 MB | 55x | 14.9x | 21.0x | 2.6x smaller | 4.9 s | 1.4 s | 3.12 |

Pied Piper's on-screen score was 5.2. Earlier runs here showed SSH.log at 5.5, but those timed gzip while the next file was packing, which made gzip look up to 6x slower. Measured cleanly, nothing here reaches 5.2 yet. Spreading blocks across cores took SSH.log from 3.0 s to 1.6 s and its score from 4.33 to 4.70. OpenStack lines carry 186,000 random UUIDs, 60,000 of them distinct. Each block keeps one shared list of the UUIDs it holds, stored as packed hex, and every pattern points into it. That took OpenStack from 22x to 30x. The UUIDs still cost about 1 MB of its 1.36 MB archive, against an entropy floor of 0.92 MB. Apache scores lowest because gzip finishes the 5 MB Apache file in 40 ms, so the time term punishes any slower compressor on small files. A search for `POSSIBLE BREAK-IN ATTEMPT` across all five read 0.8% of the bytes and answered in 77 ms.

## Where Ratcatcher fits

| Gap in the market | Ratcatcher today |
|---|---|
| Archive tiers are cheap but slow or billed per query | Search runs on the archive file itself, on your own disk or bucket |
| Searchable compressors (CLP) are systems to operate | One server, one file format, one CLI |
| Vendor compression claims can't be checked | Every archive is measured against gzip -9 and zstd -19 on the same bytes |
| Lock-in to a vendor's storage | `.rat` files live in the customer's S3 bucket, are self-describing, and restore byte for byte |

## What buyers need

| Need | Status |
|---|---|
| Automatic ingest | Done. HTTP ingest for Vector and Fluent Bit (NDJSON, JSON arrays, text, gzip) and OTLP/JSON for OpenTelemetry, with per-team tokens. Tested with the real Vector, Fluent Bit and OTel Collector binaries |
| JSON and structured logs | Done. JSON string values become columns; a generated JSON log packs 11.2x against zstd -19's 8.7x |
| Search by time range and field | Done. `service=api` and dot paths into nested JSON, logfmt fields, time ranges that skip archives outside the window |
| Archives in the customer's own S3 bucket | Done. Archives copy to S3, local disk is an LRU cache, servers sharing a bucket see each other's archives |
| Teams, sign-in, retention | Done. OIDC sign-in, groups mapped to teams with admin roles, retention per team and stream, an audit log |
| A head-to-head with CLP | Done. See below |

## Against CLP

CLP 0.14.1 (`clp`, the text-log compressor) and Ratcatcher ran on the same five LogHub files in one Linux container (node:22-bookworm-slim, arm64, 10 cores), with gzip -9 timed in the same container for the Weissman score. Both restored every file byte for byte, and both found the same matching lines as `grep -F`. Run it with `packages/engine/scripts/clp-compare.sh`; `CLP_LEVEL=19` sets CLP's zstd level.

| Log | CLP default (level 3) | CLP level 19 | Ratcatcher | Weissman: CLP 3 / CLP 19 / Ratcatcher |
|---|---|---|---|---|
| SSH.log | 18.0x | 24.1x | 88.1x | 1.20 / 1.11 / 4.81 |
| HealthApp.log | 12.4x | 16.3x | 54.6x | 1.29 / 1.08 / 4.20 |
| Zookeeper.log | 33.2x | 42.8x | 136.3x | 1.50 / 1.21 / 4.12 |
| openstack_normal2.log | 13.0x | 15.5x | 29.8x | 1.17 / 0.87 / 1.90 |
| Apache.log | 14.8x | 17.3x | 51.6x | 0.66 / 0.54 / 1.68 |
| All five | 15.7x | 20.0x | 54.7x | 1.17 / 1.06 / 3.27 |

| Measure | CLP default | Ratcatcher |
|---|---|---|
| Pack time, all five | 0.97 s | 5.38 s |
| Search, SSH.log | 184 ms | 55 ms |
| Search, the four smaller files | 8 to 24 ms | 35 to 48 ms |

Ratcatcher's archives are 2.7x to 4.6x smaller than CLP's at its best level. CLP packs about 5.5x faster at its default level. Each of these files fits in one or two 32 MB blocks, so Ratcatcher can't spread them across cores. Ratcatcher's search times include about 30 ms of Node start-up per command, which is most of its time on the small files.

CLP doesn't recognize `Jan  1` (a space-padded day) as a timestamp. From the year rollover in SSH.log onward, it treats each line as a continuation of the previous message, so a search returns 4,525 messages that hold the 19,406 matching lines. Ratcatcher has no message concept and returns lines.

### JSON logs against `clp-s`

CLP's JSON compressor (`clp-s`, same 0.14.1 release) and Ratcatcher ran on two of the JSON datasets YScope publishes for its own evaluations ([PostgreSQL](https://zenodo.org/records/10516401), [Elasticsearch](https://zenodo.org/records/10516226), CC BY 4.0), in the same container. Run it with `packages/engine/scripts/json-compare.sh`.

| Dataset | Size | gzip -9 | clp-s default | clp-s level 19 | Ratcatcher | Weissman: clp-s 19 / Ratcatcher |
|---|---|---|---|---|---|---|
| PostgreSQL, 1.0M records | 412 MB | 30.2x | 39.1x | 49.3x | 79.8x | 1.31 / 2.61 |
| Elasticsearch, 14.0M records | 8.57 GB | 54.2x | 142.8x | 223.0x | 831.1x | 3.56 / 15.72 |

| Measure | clp-s default | Ratcatcher |
|---|---|---|
| Pack time, Elasticsearch | 25.1 s | 33.1 s |
| Field search, Elasticsearch (260,431 hits) | 1.45 s | 1.18 s |
| Field search, PostgreSQL (4 hits) | 91 ms | 58 ms |
| Restores the original bytes | No. Same records, but key spacing and order are rewritten | Yes |

Both returned the same hit counts as `grep -F`. `clp-s` restored every record with the same keys and values (checked by `scripts/json-same.mjs`), but not the same file. Ratcatcher's archives are 1.6x (PostgreSQL) and 3.7x (Elasticsearch) smaller than `clp-s` at its best level.

CLP's distributed search and its web UI weren't measured.

The closest technical competitor is CLP. Both split lines into patterns and variables. CLP is further along (JSON logs, distributed search, a research pedigree). Ratcatcher's edges are a single portable file, per-column codec choice, a self-check on every block, and a product surface that shows the savings.

## Positioning

For engineers who keep logs for weeks or months and pay too much to search them. Ratcatcher packs logs 20x or more and searches them without unpacking.

## Risks

| Risk | Why it matters | Response |
|---|---|---|
| CLP ships the same idea first and open source | It's free and has a research pedigree | Ratcatcher's archives are 2.7x to 4.6x smaller on LogHub text and 1.6x to 3.7x smaller than `clp-s` on JSON, and keep the original bytes; lead with that, plus verification and the measured-savings product |
| Incumbents bundle archive search | Datadog Flex and Cribl Search already exist inside accounts teams pay for | Target teams that store logs outside those platforms, such as S3 buckets of rotated files |
| No regex search | Regex is table stakes for some users | Regex goes through `rat unpack -o - \| rg` |
| Single-process ingest | The spool and rate limits live in one server process | Run one ingest server per stream group behind a load balancer; a shared queue comes later |
