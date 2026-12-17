# Running Ratcatcher for a team

Shippers post log lines to Ratcatcher over HTTP. Ratcatcher collects them per stream, packs a `.rat` archive every few minutes, copies it to your S3 bucket and deletes it when its retention runs out. People sign in with your identity provider and see only their teams' archives.

## Ingest

Create a token in **Settings → Ingest Tokens**. The token is shown once; Ratcatcher keeps only its SHA-256. Each token belongs to one team, and everything it ships lands in that team's archives.

| Route | Body | Stream |
|---|---|---|
| `POST /api/ingest/:stream` | NDJSON (`application/x-ndjson`), a JSON array (`application/json`), or plain text lines | From the path |
| `POST /api/otlp/v1/logs` | OTLP/JSON (`application/json`). Protobuf is refused with 415 | `x-ratcatcher-stream` header, default `otlp` |

Both take `Authorization: Bearer rat_...` and optionally `Content-Encoding: gzip`. Bodies over 16 MB, or over 128 MB once gunzipped, are refused. Stream names are lowercase letters, digits, `-` and `_`.

The configs below were run against Vector 0.48.0, Fluent Bit 4.0.3 and OpenTelemetry Collector Contrib 0.128.0. Each delivered 20,000 lines with none lost. Shippers send batches in parallel, so batches can land out of order; lines inside a batch keep their order.

Lines collect in `RAT_DATA_DIR/spool` and are packed when a stream reaches `RAT_ROLL_MB` or its oldest line is `RAT_ROLL_SECONDS` old. Lines accepted before a restart are packed when the server starts again.

### Vector

```toml
[sinks.ratcatcher]
type = "http"
inputs = ["app_logs"]
uri = "https://ratcatcher.example.com/api/ingest/api"
encoding.codec = "json"
framing.method = "newline_delimited"
compression = "gzip"
auth.strategy = "bearer"
auth.token = "${RATCATCHER_TOKEN}"
request.headers.content-type = "application/x-ndjson"
request.timeout_secs = 30
batch.max_bytes = 8000000
```

### Fluent Bit

```ini
[OUTPUT]
    Name              http
    Match             *
    Host              ratcatcher.example.com
    Port              443
    tls               On
    URI               /api/ingest/edge
    Format            json
    json_date_key     date
    json_date_format  iso8601
    compress          gzip
    Header            Authorization Bearer ${RATCATCHER_TOKEN}
```

### OpenTelemetry Collector

```yaml
exporters:
  otlphttp/ratcatcher:
    logs_endpoint: https://ratcatcher.example.com/api/otlp/v1/logs
    encoding: json
    compression: gzip
    headers:
      Authorization: Bearer ${env:RATCATCHER_TOKEN}
      x-ratcatcher-stream: checkout
```

OTLP records become one JSON line each: `timestamp`, `severity`, `body`, resource and record attributes, `trace_id`, `span_id`.

## Search syntax

| You type | Matches |
|---|---|
| `connection refused` | Lines containing that exact phrase |
| `service=api` | JSON lines with `"service":"api"`, or logfmt lines with `service=api` |
| `http.status=500` | Nested JSON `{"http":{"status":500}}`, or a flat `"http.status"` key as OTLP attributes use |
| `user=alice` on shipped lines | Also matches inside the original line a shipper wrapped in `message` (Vector), `log` (Fluent Bit) or `body` (OTLP), as JSON or logfmt |
| `service=api timeout` | Both: the field and the phrase |
| `"a=b"` | The literal text `a=b`, not a field |

The time range uses each line's own time: the JSON keys `timestamp`, `@timestamp`, `time`, `ts` or `date` (epoch seconds, epoch milliseconds or ISO 8601), otherwise the first ISO 8601 time in the line. Times without a zone are UTC. Lines with no time are kept. Archives whose first and last line times fall outside the range aren't opened.

## Storage in S3

Set `RAT_S3_BUCKET` and Ratcatcher copies every archive and its `.json` record to the bucket once the gzip and zstd measurements finish. Keys look like `team/stream/2026/12/17/<id>.rat`. The local folder then acts as a cache of `RAT_CACHE_MB`; the least recently used archives that are already in the bucket are dropped first and fetched again when someone opens or searches them.

At startup the server uploads anything it never finished copying and records archives other servers wrote to the bucket, so several servers can share one bucket.

Credentials come from the AWS SDK's usual chain: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, a profile, or an instance role. The server needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on that bucket only.

To try it locally with MinIO:

```bash
MINIO_ROOT_USER=localadmin MINIO_ROOT_PASSWORD=change-me-locally minio server ~/minio-data --address 127.0.0.1:9100
```

Create the bucket in the MinIO console, then start Ratcatcher with `RAT_S3_ENDPOINT=http://127.0.0.1:9100`, `RAT_S3_FORCE_PATH_STYLE=true` and the same user and password as the AWS key pair. `pnpm --filter @ratcatcher/vault test:s3` runs the storage tests against a throwaway MinIO.

## Sign-in

Ratcatcher signs people in with any OpenID Connect provider: Okta, Google Workspace, Microsoft Entra ID, Auth0, Keycloak.

1. Register a web application with the provider. The redirect URI is `https://<your host>/api/auth/callback/oidc`.
2. Set `AUTH_OIDC_ISSUER`, `AUTH_OIDC_CLIENT_ID`, `AUTH_OIDC_CLIENT_SECRET`, `NEXTAUTH_URL` and a random `NEXTAUTH_SECRET` (`openssl rand -base64 48`).
3. Have the provider put group names in the ID token, in a claim called `groups` (or set `AUTH_GROUPS_CLAIM`). Okta also needs `AUTH_OIDC_SCOPE="openid email profile groups"`.
4. Map groups to teams with `AUTH_TEAM_MAP`, for example `eng-payments=payments,sre=payments:admin,sre=platform:admin`. `*=default` gives everyone who signs in the `default` team.

People whose groups map to no team can't sign in. Members can search, view and download their teams' archives. Admins can also upload for the team, delete archives, create and revoke ingest tokens, and change retention. Sessions last 8 hours.

Without `AUTH_OIDC_ISSUER`, `pnpm dev` runs as one local admin on the `default` team. A production server refuses to start that way unless `RAT_AUTH=none` says the open, single-user mode is intended.

To try sign-in locally, run the bundled test provider. Any username works; names starting with `admin` get the `sre` group and everyone else gets `eng`.

```bash
DEV_OIDC_CLIENT_SECRET=$(openssl rand -hex 24) pnpm --filter @ratcatcher/web dev:oidc
```

Then start the app with `AUTH_OIDC_ISSUER=http://localhost:4200`, `AUTH_OIDC_CLIENT_ID=ratcatcher-dev`, the same client secret, `AUTH_OIDC_SCOPE="openid email profile groups"`, `AUTH_TEAM_MAP="sre=default:admin,eng=default"` and `NEXTAUTH_URL=http://localhost:4100`.

## Retention

In **Settings → Retention**, each team sets days to keep all its streams, and can override that per stream. A blank field keeps archives forever. Once an hour the server deletes archives whose newest line (or, without line times, whose upload) is older than the rule, locally and in the bucket.

## Audit log

`RAT_DATA_DIR/settings/audit.jsonl` records sign-ins, uploads, downloads, deletes, token changes, retention changes and expiries, one JSON object per line. Admins and members see their teams' entries in **Settings → Audit Log**.
