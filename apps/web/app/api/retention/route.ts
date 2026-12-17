import { slugSchema, teamRetentionSchema } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { readJson } from "@/lib/read-json";
import { getAudit, getRetention } from "@/lib/vault-instance";
import { apiViewer, requireAdmin } from "@/lib/viewer";

const updateSchema = teamRetentionSchema.extend({ team: slugSchema });

export async function PUT(request: Request) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const read = await readJson(request, requestId);
  if ("response" in read) return read.response;
  const input = updateSchema.safeParse(read.body);
  if (!input.success) return errorResponse(400, input.error.issues[0]?.message ?? "Invalid retention rule.", requestId);
  try {
    const viewer = await apiViewer();
    const { team, ...rule } = input.data;
    requireAdmin(viewer, team);
    getRetention().set(team, rule);
    getAudit().record({
      actor: viewer.email,
      team,
      action: "retention.update",
      target: team,
      detail: { defaultDays: rule.defaultDays, streams: JSON.stringify(rule.streams) },
    });
    return NextResponse.json(rule);
  } catch (err) {
    return failure(err, requestId, "retention.update_failed");
  }
}
