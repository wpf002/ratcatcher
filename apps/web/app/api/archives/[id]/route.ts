import { NextResponse } from "next/server";
import { failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { log } from "@/lib/log";
import { getAudit, getVault } from "@/lib/vault-instance";
import { apiViewer, requireAdmin, viewerArchive } from "@/lib/viewer";

export async function GET(_request: Request, context: RouteContext<"/api/archives/[id]">) {
  const requestId = newRequestId();
  const { id } = await context.params;
  try {
    viewerArchive(await apiViewer(), id);
    return NextResponse.json(await getVault().details(id));
  } catch (err) {
    return failure(err, requestId, "archives.details_failed");
  }
}

export async function DELETE(request: Request, context: RouteContext<"/api/archives/[id]">) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const { id } = await context.params;
  try {
    const viewer = await apiViewer();
    const meta = viewerArchive(viewer, id);
    requireAdmin(viewer, meta.team);
    await getVault().remove(id);
    getAudit().record({ actor: viewer.email, team: meta.team, action: "archive.delete", target: id, detail: { name: meta.name } });
    log("info", "archives.deleted", { requestId, id });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return failure(err, requestId, "archives.delete_failed");
  }
}
