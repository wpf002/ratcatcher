import fs from "node:fs";
import { Readable } from "node:stream";
import { z } from "zod";
import { errorResponse, failure, newRequestId } from "@/lib/http";
import { getAudit, getVault } from "@/lib/vault-instance";
import { apiViewer, viewerArchive } from "@/lib/viewer";

const downloadQuerySchema = z.strictObject({ format: z.enum(["rat", "original"]).default("rat") });

function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function webStream(stream: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(stream) as ReadableStream<Uint8Array>;
}

export async function GET(request: Request, context: RouteContext<"/api/archives/[id]/download">) {
  const requestId = newRequestId();
  const query = downloadQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return errorResponse(400, "Format must be rat or original.", requestId);
  const { id } = await context.params;
  try {
    const vault = getVault();
    const viewer = await apiViewer();
    const scoped = viewerArchive(viewer, id);
    getAudit().record({
      actor: viewer.email,
      team: scoped.team,
      action: "archive.download",
      target: id,
      detail: { name: scoped.name, format: query.data.format },
    });
    if (query.data.format === "original") {
      const { meta, stream } = await vault.originalStream(id);
      return new Response(webStream(stream), {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(meta.rawBytes),
          "content-disposition": attachment(meta.name),
        },
      });
    }
    const meta = vault.get(id);
    return new Response(webStream(fs.createReadStream(await vault.archivePath(id))), {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(meta.packedBytes),
        "content-disposition": attachment(`${meta.name}.rat`),
      },
    });
  } catch (err) {
    return failure(err, requestId, "archives.download_failed");
  }
}
