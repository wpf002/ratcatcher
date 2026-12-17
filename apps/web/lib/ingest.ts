import zlib from "node:zlib";
import { type IngestTokenSummary, PayloadError } from "@ratcatcher/vault";
import type { NextResponse } from "next/server";
import { errorResponse, failure } from "./http";
import { getTokens } from "./vault-instance";

/** Largest compressed or plain request body; shippers batch well under this. */
export const MAX_INGEST_BODY_BYTES = 16 * 1024 * 1024;
/** Largest body after gunzip, so a small hostile gzip can't fill memory. */
const MAX_INFLATED_BYTES = 128 * 1024 * 1024;

export class IngestRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The team behind a `Bearer rat_...` header, or a 401. */
export function authenticate(request: Request): IngestTokenSummary {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const record = token === "" ? null : getTokens().verify(token);
  if (!record) throw new IngestRequestError(401, "Send a valid ingest token as Authorization: Bearer rat_...");
  return record;
}

async function readCapped(request: Request): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_INGEST_BODY_BYTES) throw new IngestRequestError(413, "Send batches under 16 MB.");
  if (!request.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = request.body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    total += next.value.length;
    if (total > MAX_INGEST_BODY_BYTES) {
      await reader.cancel();
      throw new IngestRequestError(413, "Send batches under 16 MB.");
    }
    chunks.push(Buffer.from(next.value));
  }
  return Buffer.concat(chunks, total);
}

/** The request body as text, gunzipped when the shipper compressed it. */
export async function bodyText(request: Request): Promise<string> {
  const raw = await readCapped(request);
  const encoding = (request.headers.get("content-encoding") ?? "").toLowerCase();
  if (encoding === "" || encoding === "identity") return raw.toString("utf8");
  if (encoding !== "gzip") throw new IngestRequestError(415, "Only gzip or uncompressed bodies are accepted.");
  try {
    return zlib.gunzipSync(raw, { maxOutputLength: MAX_INFLATED_BYTES }).toString("utf8");
  } catch (err) {
    throw new IngestRequestError(400, `The gzip body could not be read: ${(err as Error).message}`);
  }
}

export function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) throw new PayloadError("Body is not valid JSON.");
    throw err;
  }
}

/** Maps ingest problems to their status; anything unexpected becomes a logged 500. */
export function ingestFailure(err: unknown, requestId: string): NextResponse {
  if (err instanceof IngestRequestError) return errorResponse(err.status, err.message, requestId);
  if (err instanceof PayloadError) return errorResponse(400, err.message, requestId);
  return failure(err, requestId, "ingest.failed");
}
