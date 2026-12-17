import { errorResponse } from "./http";

/** The parsed JSON body, or a 400 response to send back. */
export async function readJson(request: Request, requestId: string): Promise<{ body: unknown } | { response: Response }> {
  try {
    return { body: await request.json() };
  } catch (err) {
    if (err instanceof SyntaxError) return { response: errorResponse(400, "The request body must be JSON.", requestId) };
    throw err;
  }
}
