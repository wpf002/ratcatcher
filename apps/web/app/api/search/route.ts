import { searchQuerySchema, searchVault } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { getVault } from "@/lib/vault-instance";

export async function POST(request: Request) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  let body: unknown;
  try {
    body = await request.json();
  } catch (err) {
    if (err instanceof SyntaxError) return errorResponse(400, "The request body must be JSON.", requestId);
    throw err;
  }
  const query = searchQuerySchema.safeParse(body);
  if (!query.success) return errorResponse(400, query.error.issues[0]?.message ?? "Invalid search.", requestId);
  try {
    return NextResponse.json(await searchVault(getVault(), query.data));
  } catch (err) {
    return failure(err, requestId, "search.failed");
  }
}
