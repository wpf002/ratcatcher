import { bodyLines, slugSchema } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { newRequestId } from "@/lib/http";
import { authenticate, bodyText, IngestRequestError, ingestFailure } from "@/lib/ingest";
import { log } from "@/lib/log";
import { getSpool } from "@/lib/vault-instance";

/** Vector `http` sink and Fluent Bit `http` output: NDJSON, a JSON array, or plain text lines. */
export async function POST(request: Request, context: { params: Promise<{ stream: string }> }) {
  const requestId = newRequestId();
  try {
    const token = authenticate(request);
    const stream = slugSchema.safeParse((await context.params).stream);
    if (!stream.success) throw new IngestRequestError(400, "Stream names use lowercase letters, digits, - or _.");
    const lines = bodyLines(await bodyText(request), request.headers.get("content-type") ?? "text/plain");
    await (await getSpool()).append(token.team, stream.data, lines);
    log("info", "ingest.accepted", { requestId, team: token.team, stream: stream.data, lines: lines.length, token: token.id });
    return NextResponse.json({ accepted: lines.length }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return ingestFailure(err, requestId);
  }
}
