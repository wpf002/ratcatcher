import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { levelSchema, slugSchema, summarize } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { log } from "@/lib/log";
import { getAudit, getVault } from "@/lib/vault-instance";
import { apiViewer, chooseTeam, visibleArchives } from "@/lib/viewer";

const uploadQuerySchema = z.strictObject({ level: levelSchema.default("default"), team: slugSchema.optional() });
const FILE_NAME_HEADER = "x-file-name";

export async function GET() {
  const requestId = newRequestId();
  try {
    const archives = visibleArchives(await apiViewer());
    return NextResponse.json({ archives, summary: summarize(archives) });
  } catch (err) {
    return failure(err, requestId, "archives.list_failed");
  }
}

export async function POST(request: Request) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const query = uploadQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return errorResponse(400, "Level must be fast, default or max, and team a team slug.", requestId);
  if (!request.body) return errorResponse(400, "The upload has no body.", requestId);
  const name = decodeURIComponent(request.headers.get(FILE_NAME_HEADER) ?? "untitled.log");

  try {
    const viewer = await apiViewer();
    const team = chooseTeam(viewer, query.data.team);
    const body = Readable.fromWeb(request.body as NodeReadableStream<Uint8Array>);
    const meta = await getVault().ingest(body, { name, level: query.data.level, team });
    getAudit().record({ actor: viewer.email, team, action: "archive.upload", target: meta.id, detail: { name: meta.name } });
    log("info", "archives.ingested", { requestId, id: meta.id, rawBytes: meta.rawBytes, packedBytes: meta.packedBytes });
    return NextResponse.json(meta, { status: 201 });
  } catch (err) {
    return failure(err, requestId, "archives.ingest_failed");
  }
}
