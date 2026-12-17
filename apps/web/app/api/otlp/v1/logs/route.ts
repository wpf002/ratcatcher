import { otlpLines, slugSchema } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { newRequestId } from "@/lib/http";
import { authenticate, bodyText, IngestRequestError, ingestFailure, parseJsonBody } from "@/lib/ingest";
import { log } from "@/lib/log";
import { getSpool } from "@/lib/vault-instance";

const STREAM_HEADER = "x-ratcatcher-stream";
const DEFAULT_OTLP_STREAM = "otlp";

/** OTLP/HTTP logs in JSON encoding. Point an OpenTelemetry exporter's logs endpoint here. */
export async function POST(request: Request) {
  const requestId = newRequestId();
  try {
    const token = authenticate(request);
    if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
      throw new IngestRequestError(415, "Send OTLP logs as JSON (exporter encoding: json).");
    }
    const stream = slugSchema.safeParse(request.headers.get(STREAM_HEADER) ?? DEFAULT_OTLP_STREAM);
    if (!stream.success) throw new IngestRequestError(400, `${STREAM_HEADER} must use lowercase letters, digits, - or _.`);
    const lines = otlpLines(parseJsonBody(await bodyText(request)));
    await (await getSpool()).append(token.team, stream.data, lines);
    log("info", "ingest.accepted", { requestId, team: token.team, stream: stream.data, lines: lines.length, token: token.id });
    // An empty object is a full success in OTLP's partial-success response.
    return NextResponse.json({}, { headers: { "x-request-id": requestId } });
  } catch (err) {
    return ingestFailure(err, requestId);
  }
}
