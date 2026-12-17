# Ratcatcher

Shrinks log files and searches them without unpacking. Lossless.

The name is a nod to the Pied Piper, who caught rats for a living.

## Setup

You need a Mac or Linux machine with Node 22.18 or newer and pnpm 10.

```bash
./bootstrap.sh
```

That installs, builds, lints, runs the tests and links the command to `~/.local/bin/rat`.

## Web app

```bash
pnpm start
```

Open http://127.0.0.1:4100. Drop a log file anywhere on the page, or use Upload. The split arrow next to Upload picks the pack level.

| Page | What it shows |
|---|---|
| Overview | Total ratio, bytes stored, savings at S3 prices, and every archive against gzip -9 and zstd -19 |
| Archive | Size and speed per compressor, Weissman score, block layout, SHA-256, Verify, downloads, Delete |
| Search | Phrases and `field=value` filters by stream, archive and time range, with how much of the data was read |
| Settings | Ingest tokens, retention per team and stream, audit log |

Uploads return as soon as the file is packed and checked. gzip and zstd run afterwards on the same bytes and the page fills them in.

For live reload while working on the UI: `pnpm dev`.

Shipping from Vector, Fluent Bit or OpenTelemetry, storing archives in S3, SSO sign-in and retention are covered in [docs/operations.md](docs/operations.md).

### Configuration

Copy `apps/web/.env.example` to `apps/web/.env.local` to change them.

| Variable | Default | Meaning |
|---|---|---|
| `RAT_DATA_DIR` | `apps/web/data` | Where archives, the spool and settings live |
| `RAT_MAX_UPLOAD_MB` | `2048` | Largest upload accepted |
| `RAT_ROLL_MB` | `64` | Pack a shipped stream once it holds this much |
| `RAT_ROLL_SECONDS` | `300` | Pack a shipped stream once its oldest line is this old |
| `RAT_S3_BUCKET` | unset | Copy archives to this bucket; local disk becomes a cache |
| `RAT_S3_REGION` | `us-east-1` | Bucket region |
| `RAT_S3_ENDPOINT` | unset | For MinIO, R2 or other S3-compatible storage |
| `RAT_S3_PREFIX` | empty | Key prefix, ending in `/` |
| `RAT_S3_FORCE_PATH_STYLE` | `false` | `true` for MinIO |
| `RAT_CACHE_MB` | `10240` | Local space for archives that are already in the bucket |
| `AUTH_OIDC_ISSUER` | unset | Turns on SSO; see [docs/operations.md](docs/operations.md#sign-in) |
| `RAT_AUTH` | unset | `none` lets a production server run single-user without SSO |

The server listens on 127.0.0.1. Every browser POST, PUT and DELETE must carry an `Origin` header that matches the host, so other sites can't drive it.

### HTTP API

```bash
curl -X POST "http://127.0.0.1:4100/api/archives?level=default" \
  -H "Origin: http://127.0.0.1:4100" -H "x-file-name: app.log" \
  --data-binary @app.log
curl -X POST http://127.0.0.1:4100/api/search -H "Origin: http://127.0.0.1:4100" \
  -H "content-type: application/json" -d '{"phrase":"timeout","ignoreCase":true}'
```

| Route | Does |
|---|---|
| `GET /api/archives` | List archives and totals |
| `POST /api/archives?level=fast\|default\|max` | Pack the request body |
| `GET /api/archives/:id` | Archive record, SHA-256 and blocks |
| `DELETE /api/archives/:id` | Delete an archive |
| `POST /api/archives/:id/verify` | Check every byte |
| `GET /api/archives/:id/download?format=rat\|original` | Download the archive or the restored log |
| `POST /api/search` | `{ phrase, ignoreCase?, archiveIds?, streams?, from?, to?, limit? }` |
| `POST /api/ingest/:stream` | Shipped lines; needs an ingest token |
| `POST /api/otlp/v1/logs` | OTLP/JSON logs; needs an ingest token |
| `POST /api/tokens`, `DELETE /api/tokens/:id` | Create or revoke an ingest token (admins) |
| `PUT /api/retention` | `{ team, defaultDays, streams }` (admins) |
| `GET /api/health` | Liveness and archive count |

With SSO on, the archive, search, token and retention routes need a signed-in session.

## Command line

```bash
rat pack server.log                  # writes server.log.rat, keeps the original
rat find "timeout" server.log.rat    # prints matching lines
rat find -i -n "timeout" logs/       # any case, line numbers, every .rat in a folder
rat find -c "ERROR" server.log.rat   # just the count
rat unpack server.log.rat            # restores the original
rat verify server.log.rat            # checks every byte
rat info server.log.rat              # sizes and layout
```

`pack` takes `--fast` or `--max`. Nothing is overwritten unless you add `--force`. Archives from the web app and the CLI are the same format.

## Results

Packed size in bytes, measured on a two-core Linux machine. Smaller is better.

| File | Original | zstd -19 | xz -9e | rat | rat --max |
|---|---|---|---|---|---|
| nginx log | 6,991,577 | 263,460 | 238,488 | 220,581 | 211,266 |
| nginx JSON log | 12,137,777 | 264,612 | 228,132 | 221,049 | 212,014 |
| Apache log | 2,370,789 | 126,798 | **118,072** | 126,865 | 118,680 |
| HDFS log (CSV) | 20,787,271 | 1,114,736 | 978,764 | 695,957 | 664,467 |
| 16 systems mixed | 4,458,875 | 331,457 | 303,960 | 261,594 | 236,561 |

The nginx and Apache files come from `elastic/examples`, the HDFS file from `logpai/loglizer`
and the mixed file from `logpai/loghub`. Run it on your own logs:

```bash
pnpm --filter @ratcatcher/engine bench path/to/server.log -- "phrase to search for"
```

How Ratcatcher compares with CLP, Loki, Elastic, ClickHouse, Datadog, Cribl, Hydrolix and Axiom: [docs/market-analysis.md](docs/market-analysis.md).

## How it works

1. The file is cut into 32 MB blocks on line breaks.
2. Lines with the same wording share one pattern. The parts that change become columns.
3. Each column is stored the cheapest way: a constant, numbers, differences between numbers,
   a dictionary, or a lookup from another column.
4. A search phrase is matched against the patterns first. Only columns that could hold the rest
   get opened, and only matching lines are rebuilt.
5. If patterns don't help, the block falls back to ordinary zstd (or Brotli with `--max`).

Every block is unpacked and compared while packing. If one byte differs, nothing is saved.

## Limits

- It's for logs and other repetitive text. Photos, video and encrypted files won't shrink.
- Search is exact phrases, not regex. For regex: `rat unpack app.log.rat -o - | rg 'pattern'`
- `--ignore-case` covers A to Z only.
- On files of a few MB, unpacking with zstd and scanning is often just as fast.
- A single line over 128 MB is cut in two, so a phrase across that cut is missed.
- Archives aren't encrypted.
- OTLP is JSON only. Protobuf OTLP is refused.
- Rate limits and the ingest spool are per server process.
- Files under a few KB come out larger than they went in. The archive index has a fixed cost.

## Code

| Path | What it does |
|---|---|
| `packages/engine/src/tokenize.ts` | Splits lines into words and gaps |
| `packages/engine/src/templates.ts` | Finds patterns and assigns columns |
| `packages/engine/src/columns.ts` | Stores, reads and matches columns |
| `packages/engine/src/uuid-pool.ts` | One shared UUID list per block |
| `packages/engine/src/segment.ts` | One block: encode, decode, search |
| `packages/engine/src/archive.ts` | File format, checksums, multi-block search |
| `packages/engine/src/pack-pool.ts`, `pack-worker.ts` | Packs blocks on worker threads |
| `packages/engine/src/cli.ts` | The `rat` command |
| `packages/engine/src/bench.ts` | Comparison with gzip, zstd and xz |
| `packages/vault/src/vault.ts` | Stores archives on disk, measures baselines, verify, delete |
| `packages/vault/src/search.ts` | Search across archives by phrase, field, stream and time |
| `packages/vault/src/line-filter.ts` | Line times, `field=value` matching, search text parsing |
| `packages/vault/src/remote.ts` | S3 uploads, downloads and deletes |
| `packages/vault/src/spool.ts` | Collects shipped lines and packs them per stream |
| `packages/vault/src/events.ts` | Turns NDJSON, JSON arrays and OTLP into lines |
| `packages/vault/src/tokens.ts` | Ingest tokens, stored as hashes |
| `packages/vault/src/retention.ts`, `audit.ts` | Retention rules and sweep, audit log |
| `packages/vault/src/score.ts` | Ratios, Weissman score, totals |
| `apps/web/app` | Next.js pages and API routes |
| `apps/web/lib/auth.ts`, `viewer.ts`, `proxy.ts` | SSO, team scoping, the request gate |
| `apps/web/components` | Upload, search and archive UI |

`pnpm test`, `pnpm typecheck` and `pnpm lint` run across all three packages.
