import NextAuth from "next-auth";
import { authOptions } from "@/lib/auth";
import { errorResponse, newRequestId } from "@/lib/http";

type Handler = (request: Request, context: { params: Promise<{ nextauth: string[] }> }) => Promise<Response>;

function handle(): Handler {
  const options = authOptions();
  if (!options) return async () => errorResponse(404, "Sign-in is off in single-user mode.", newRequestId());
  return NextAuth(options) as Handler;
}

export const GET: Handler = (request, context) => handle()(request, context);
export const POST: Handler = (request, context) => handle()(request, context);
