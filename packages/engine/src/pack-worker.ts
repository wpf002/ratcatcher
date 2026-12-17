import { parentPort } from "node:worker_threads";
import { encodeBlock, type BlockJob, type BlockReply } from "./pack-pool.ts";

if (!parentPort) throw new Error("pack-worker must run in a worker thread");
const port = parentPort;

port.on("message", (job: BlockJob) => {
  let reply: BlockReply;
  try {
    const data = encodeBlock(Buffer.from(job.raw.buffer, job.raw.byteOffset, job.raw.byteLength), job.level);
    const exact = new Uint8Array(data);
    reply = { id: job.id, data: exact };
    port.postMessage(reply, [exact.buffer]);
  } catch (err) {
    reply = { id: job.id, error: err instanceof Error ? err.message : String(err) };
    port.postMessage(reply);
  }
});
