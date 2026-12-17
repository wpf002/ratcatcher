import { randomUUID } from "node:crypto";
import { VaultError, type VaultErrorCode } from "@ratcatcher/vault";
import { NextResponse } from "next/server";
import { log } from "./log";
import { AccessError } from "./viewer";

const STATUS_BY_CODE: Record<VaultErrorCode, number> = { not_found: 404, too_large: 413, invalid: 400 };

export function newRequestId(): string {
  return randomUUID();
}

export function errorResponse(status: number, message: string, requestId: string): NextResponse {
  return NextResponse.json({ error: message, requestId }, { status, headers: { "x-request-id": requestId } });
}

/** Maps known errors to their status and hides everything else behind a generic 500 with the request id. */
export function failure(err: unknown, requestId: string, event: string): NextResponse {
  if (err instanceof VaultError) return errorResponse(STATUS_BY_CODE[err.code], err.message, requestId);
  if (err instanceof AccessError) return errorResponse(err.status, err.message, requestId);
  log("error", event, { requestId, error: err instanceof Error ? err.stack : String(err) });
  return errorResponse(500, "Something went wrong on the server.", requestId);
}

/**
 * Mutations must come from a page served by this app. Browsers always send Origin on POST and DELETE,
 * so a missing or foreign Origin means a cross-site form or script.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch (err) {
    if (err instanceof TypeError) return false;
    throw err;
  }
}

export function forbidden(requestId: string): NextResponse {
  return errorResponse(403, "Requests must come from the Ratcatcher app.", requestId);
}
