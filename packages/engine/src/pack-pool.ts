import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Worker } from "node:worker_threads";
import { encodeSegment, Segment } from "./segment.ts";
import type { Level } from "./streams.ts";

/** Peak memory per worker on 32 MB blocks: nine workers packing Elasticsearch logs peaked at 3.2 GB together. */
const WORKER_MEMORY_BYTES = 400 * 1024 * 1024;
/** Packing may use up to this share of the machine's (or container's) memory. */
const PACK_MEMORY_SHARE = 0.5;
const MAX_WORKERS = 16;
const SELF_CHECK_FAILED = "Self-check failed: a block did not unpack to the same bytes. Nothing was saved.";

export interface BlockJob {
  id: number;
  raw: Uint8Array;
  level: Level;
}
export type BlockReply = { id: number; data: Uint8Array } | { id: number; error: string };

/** Encodes one block and proves it unpacks to the same bytes. */
export function encodeBlock(raw: Buffer, level: Level): Buffer {
  const data = encodeSegment(raw, level);
  if (!new Segment(data, raw.length).decode().equals(raw)) throw new Error(SELF_CHECK_FAILED);
  return data;
}

/** One worker per spare core, as many as fit in the memory share. */
export function defaultPoolSize(cores = os.availableParallelism(), memoryBytes = availableMemory()): number {
  const byMemory = Math.floor((memoryBytes * PACK_MEMORY_SHARE) / WORKER_MEMORY_BYTES);
  return Math.max(1, Math.min(MAX_WORKERS, cores - 1, byMemory));
}

/** A container's memory limit when there is one, else the machine's. */
function availableMemory(): number {
  const limit = process.constrainedMemory();
  return limit > 0 ? Math.min(limit, os.totalmem()) : os.totalmem();
}

/** The worker entry sits beside this file, as .ts under the test runner and .js once built. */
function workerPath(): string {
  const here = fileURLToPath(import.meta.url);
  return path.join(path.dirname(here), `pack-worker${path.extname(here)}`);
}

/**
 * Next bundles this package, and its bundler rewrites any `new Worker(...)` it can see into a
 * copied asset that lacks the worker's imports. Loading the class at run time keeps it from looking.
 */
function startWorker(file: string): Worker {
  const threads = process.getBuiltinModule("node:worker_threads");
  return new threads.Worker(file);
}

interface Pending {
  resolve: (data: Buffer) => void;
  reject: (err: Error) => void;
}

/** Worker threads that encode blocks side by side. Jobs finish in any order; callers keep their own order. */
export class BlockPool {
  readonly size: number;
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private queue: { job: BlockJob; pending: Pending }[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 0;
  private failure: Error | null = null;

  constructor(size = defaultPoolSize()) {
    this.size = size;
  }

  private spawn(): Worker {
    const worker = startWorker(workerPath());
    worker.on("message", (reply: BlockReply) => {
      const pending = this.pending.get(reply.id);
      this.pending.delete(reply.id);
      this.idle.push(worker);
      this.drain();
      if (!pending) return;
      if ("error" in reply) pending.reject(new Error(reply.error));
      else pending.resolve(Buffer.from(reply.data.buffer, reply.data.byteOffset, reply.data.byteLength));
    });
    worker.on("error", (err) => this.fail(err));
    worker.on("exit", (code) => {
      if (code !== 0) this.fail(new Error(`A pack worker stopped with code ${code}`));
    });
    this.workers.push(worker);
    return worker;
  }

  private fail(err: Error): void {
    this.failure ??= err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const q of this.queue) q.pending.reject(err);
    this.queue = [];
  }

  private drain(): void {
    while (this.queue.length > 0) {
      const worker = this.idle.pop() ?? (this.workers.length < this.size ? this.spawn() : undefined);
      if (!worker) return;
      const { job, pending } = this.queue.shift()!;
      this.pending.set(job.id, pending);
      worker.postMessage(job, [job.raw.buffer as ArrayBuffer]);
    }
  }

  /** Copies `raw` to the worker, so the caller may reuse it once this returns. */
  encode(raw: Buffer, level: Level): Promise<Buffer> {
    if (this.failure) return Promise.reject(this.failure);
    const job: BlockJob = { id: this.nextId++, raw: new Uint8Array(raw), level };
    return new Promise<Buffer>((resolve, reject) => {
      this.queue.push({ job, pending: { resolve, reject } });
      this.drain();
    });
  }

  async close(): Promise<void> {
    const workers = this.workers;
    this.workers = [];
    this.idle = [];
    await Promise.all(workers.map((w) => w.terminate()));
  }
}
