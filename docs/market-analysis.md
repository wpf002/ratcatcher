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
| Searchable compressors (CLP) are systems to operate | One file format, one CLI, one small web app |
| Vendor compression claims can't be checked | Every upload is measured against gzip -9 and zstd -19 on the same bytes |
| Lock-in to a vendor's storage | `.rat` files are self-describing, verifiable with checksums, and restore byte for byte |

The closest technical competitor is CLP. Both split lines into patterns and variables. CLP is further along (JSON logs, distributed search, a research pedigree). Ratcatcher's edges are a single portable file, per-column codec choice, a self-check on every block, and a product surface that shows the savings.

## Positioning

For engineers who keep logs for weeks or months and pay too much to search them. Ratcatcher packs logs 20x or more and searches them without unpacking.

## Risks

| Risk | Why it matters | Response |
|---|---|---|
| CLP ships the same idea first and open source | Hard to win on the core algorithm alone | Win on the file format, verification, and the measured-savings product |
| Incumbents bundle archive search | Datadog Flex and Cribl Search already exist inside accounts teams pay for | Target teams that store logs outside those platforms, such as S3 buckets of rotated files |
| Exact-phrase search only | Regex and field queries are table stakes for some users | Regex today goes through `rat unpack -o - \| rg`; field queries are the next engine feature |
| Single-node v1 | No multi-user access, no object storage | See the roadmap in the README |
