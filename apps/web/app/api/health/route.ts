import { NextResponse } from "next/server";
import { failure, newRequestId } from "@/lib/http";
import { getVault } from "@/lib/vault-instance";

export async function GET() {
  const requestId = newRequestId();
  try {
    const { archives, unreadable } = getVault().list();
    return NextResponse.json({ ok: true, archives: archives.length, unreadable: unreadable.length });
  } catch (err) {
    return failure(err, requestId, "health.failed");
  }
}
