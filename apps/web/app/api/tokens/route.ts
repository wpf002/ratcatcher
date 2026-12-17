import { slugSchema } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { readJson } from "@/lib/read-json";
import { getAudit, getTokens } from "@/lib/vault-instance";
import { apiViewer, requireAdmin } from "@/lib/viewer";

const MAX_TOKEN_NAME = 80;
const createTokenSchema = z.strictObject({ team: slugSchema, name: z.string().trim().min(1).max(MAX_TOKEN_NAME) });

/** Creates an ingest token. The secret is in this response only; the server keeps its hash. */
export async function POST(request: Request) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const read = await readJson(request, requestId);
  if ("response" in read) return read.response;
  const input = createTokenSchema.safeParse(read.body);
  if (!input.success) return errorResponse(400, "Give the token a name and a team.", requestId);
  try {
    const viewer = await apiViewer();
    requireAdmin(viewer, input.data.team);
    const created = getTokens().create({ ...input.data, createdBy: viewer.email });
    getAudit().record({
      actor: viewer.email,
      team: input.data.team,
      action: "token.create",
      target: created.record.id,
      detail: { name: input.data.name },
    });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return failure(err, requestId, "tokens.create_failed");
  }
}
