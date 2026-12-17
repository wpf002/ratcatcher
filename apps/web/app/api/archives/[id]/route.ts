import { NextResponse } from "next/server";
import { failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { log } from "@/lib/log";
import { getVault } from "@/lib/vault-instance";

export async function GET(_request: Request, context: RouteContext<"/api/archives/[id]">) {
  const requestId = newRequestId();
  const { id } = await context.params;
  try {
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
    await getVault().remove(id);
    log("info", "archives.deleted", { requestId, id });
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return failure(err, requestId, "archives.delete_failed");
  }
}
