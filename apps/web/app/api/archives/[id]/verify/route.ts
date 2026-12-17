import { NextResponse } from "next/server";
import { failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { getVault } from "@/lib/vault-instance";
import { apiViewer, viewerArchive } from "@/lib/viewer";

export async function POST(request: Request, context: RouteContext<"/api/archives/[id]/verify">) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const { id } = await context.params;
  try {
    viewerArchive(await apiViewer(), id);
    return NextResponse.json(await getVault().verify(id));
  } catch (err) {
    return failure(err, requestId, "archives.verify_failed");
  }
}
