/** The `error` text an API route sent, or a status line when the body has none. */
export async function responseError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch((err: unknown) => {
    if (err instanceof SyntaxError) return null;
    throw err;
  });
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  return `Request failed (${response.status}).`;
}
