import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;
const UPLOAD_PART_BYTES = 16 * 1024 * 1024;
const UPLOAD_PARALLEL_PARTS = 4;

export interface S3Settings {
  bucket: string;
  region: string;
  /** Key prefix inside the bucket, ending in "/" when set. */
  prefix: string;
  /** For S3-compatible stores such as MinIO or R2. */
  endpoint?: string;
  forcePathStyle: boolean;
}

/**
 * The bucket that holds every archive and its metadata. Credentials come from the standard AWS
 * chain (environment, profile, instance role), never from Ratcatcher's own settings.
 */
export class S3Remote {
  private readonly client: S3Client;
  private readonly settings: S3Settings;

  constructor(settings: S3Settings) {
    this.settings = settings;
    this.client = new S3Client({
      region: settings.region,
      endpoint: settings.endpoint,
      forcePathStyle: settings.forcePathStyle,
      maxAttempts: MAX_ATTEMPTS,
      requestHandler: { requestTimeout: REQUEST_TIMEOUT_MS, connectionTimeout: REQUEST_TIMEOUT_MS },
    });
  }

  private key(relative: string): string {
    return this.settings.prefix + relative;
  }

  async putFile(relative: string, filePath: string): Promise<void> {
    await new Upload({
      client: this.client,
      params: { Bucket: this.settings.bucket, Key: this.key(relative), Body: fs.createReadStream(filePath) },
      partSize: UPLOAD_PART_BYTES,
      queueSize: UPLOAD_PARALLEL_PARTS,
    }).done();
  }

  async putText(relative: string, text: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.settings.bucket,
        Key: this.key(relative),
        Body: text,
        ContentType: "application/json",
      }),
    );
  }

  /** Downloads to `filePath`. Returns false when the object doesn't exist. */
  async getFile(relative: string, filePath: string): Promise<boolean> {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.settings.bucket, Key: this.key(relative) }));
      if (!(response.Body instanceof Readable)) throw new Error(`Unexpected body type for ${relative}`);
      await pipeline(response.Body, fs.createWriteStream(filePath, { flags: "wx" }));
      return true;
    } catch (err) {
      if (err instanceof NoSuchKey) return false;
      throw err;
    }
  }

  async getText(relative: string): Promise<string | null> {
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.settings.bucket, Key: this.key(relative) }));
      return (await response.Body?.transformToString("utf8")) ?? null;
    } catch (err) {
      if (err instanceof NoSuchKey) return null;
      throw err;
    }
  }

  async delete(relatives: string[]): Promise<void> {
    if (relatives.length === 0) return;
    const response = await this.client.send(
      new DeleteObjectsCommand({
        Bucket: this.settings.bucket,
        Delete: { Objects: relatives.map((relative) => ({ Key: this.key(relative) })), Quiet: true },
      }),
    );
    if (response.Errors && response.Errors.length > 0) {
      throw new Error(`S3 refused to delete ${response.Errors.map((e) => `${e.Key}: ${e.Code}`).join(", ")}`);
    }
  }

  /** Every key under the prefix that ends with `suffix`, relative to the prefix. */
  async *list(suffix: string): AsyncGenerator<string> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.settings.bucket, Prefix: this.settings.prefix, ContinuationToken: token }),
      );
      for (const object of page.Contents ?? []) {
        if (object.Key?.endsWith(suffix)) yield object.Key.slice(this.settings.prefix.length);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}
