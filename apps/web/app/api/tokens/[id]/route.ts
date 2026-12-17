import { NextResponse } from "next/server";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { getAudit, getTokens } from "@/lib/vault-instance";
import { apiViewer } from "@/lib/viewer";

export async function DELETE(request: Request, context: RouteContext<"/api/tokens/[id]">) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const { id } = await context.params;
  try {
    const viewer = await apiViewer();
    const adminTeams = viewer.teams.filter((grant) => grant.admin).map((grant) => grant.team);
    const revoked = getTokens().revoke(id, adminTeams);
    if (!revoked) return errorResponse(404, "No token with that id on a team you administer.", requestId);
    getAudit().record({
      actor: viewer.email,
      team: revoked.team,
      action: "token.revoke",
      target: id,
      detail: { name: revoked.name },
    });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return failure(err, requestId, "tokens.revoke_failed");
  }
}
