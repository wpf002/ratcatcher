import { searchQuerySchema, searchVault } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { errorResponse, failure, forbidden, isSameOrigin, newRequestId } from "@/lib/http";
import { readJson } from "@/lib/read-json";
import { getVault } from "@/lib/vault-instance";
import { apiViewer, teamNames } from "@/lib/viewer";

export async function POST(request: Request) {
  const requestId = newRequestId();
  if (!isSameOrigin(request)) return forbidden(requestId);
  const read = await readJson(request, requestId);
  if ("response" in read) return read.response;
  const query = searchQuerySchema.safeParse(read.body);
  if (!query.success) return errorResponse(400, query.error.issues[0]?.message ?? "Invalid search.", requestId);
  try {
    return NextResponse.json(await searchVault(getVault(), query.data, teamNames(await apiViewer())));
  } catch (err) {
    return failure(err, requestId, "search.failed");
  }
}
