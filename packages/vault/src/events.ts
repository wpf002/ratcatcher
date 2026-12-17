import { z } from "zod";

/** OTLP times are nanoseconds since the epoch. */
const NANOS_PER_MS = 1_000_000n;

const anyValueSchema: z.ZodType<AnyValue> = z.lazy(() =>
  z.object({
    stringValue: z.string().optional(),
    boolValue: z.boolean().optional(),
    intValue: z.union([z.string(), z.number()]).optional(),
    doubleValue: z.number().optional(),
    arrayValue: z.object({ values: z.array(anyValueSchema).default([]) }).optional(),
    kvlistValue: z.object({ values: z.array(keyValueSchema).default([]) }).optional(),
    bytesValue: z.string().optional(),
  }),
);
const keyValueSchema = z.object({ key: z.string(), value: anyValueSchema.optional() });

interface AnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values: AnyValue[] };
  kvlistValue?: { values: { key: string; value?: AnyValue }[] };
  bytesValue?: string;
}

const otlpSchema = z.object({
  resourceLogs: z
    .array(
      z.object({
        resource: z.object({ attributes: z.array(keyValueSchema).default([]) }).optional(),
        scopeLogs: z
          .array(
            z.object({
              logRecords: z
                .array(
                  z.object({
                    timeUnixNano: z.union([z.string(), z.number()]).optional(),
                    observedTimeUnixNano: z.union([z.string(), z.number()]).optional(),
                    severityText: z.string().optional(),
                    body: anyValueSchema.optional(),
                    attributes: z.array(keyValueSchema).default([]),
                    traceId: z.string().optional(),
                    spanId: z.string().optional(),
                  }),
                )
                .default([]),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export class PayloadError extends Error {}

function plain(value: AnyValue | undefined): unknown {
  if (!value) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.intValue !== undefined) return Number(value.intValue);
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.arrayValue) return value.arrayValue.values.map(plain);
  if (value.kvlistValue) return attributes(value.kvlistValue.values);
  return value.bytesValue ?? null;
}

function attributes(list: { key: string; value?: AnyValue }[]): Record<string, unknown> {
  return Object.fromEntries(list.map((kv) => [kv.key, plain(kv.value)]));
}

function nanosToIso(nanos: string | number | undefined): string | null {
  if (nanos === undefined || nanos === "" || nanos === 0 || nanos === "0") return null;
  return new Date(Number(BigInt(nanos) / NANOS_PER_MS)).toISOString();
}

/** One JSON line per OTLP log record, with resource and record attributes merged in. */
export function otlpLines(payload: unknown): string[] {
  const parsed = otlpSchema.safeParse(payload);
  if (!parsed.success) throw new PayloadError("Body is not an OTLP/JSON logs request.");
  const lines: string[] = [];
  for (const resourceLog of parsed.data.resourceLogs) {
    const resource = attributes(resourceLog.resource?.attributes ?? []);
    for (const scope of resourceLog.scopeLogs) {
      for (const record of scope.logRecords) {
        const event: Record<string, unknown> = {
          timestamp: nanosToIso(record.timeUnixNano) ?? nanosToIso(record.observedTimeUnixNano),
          severity: record.severityText ?? null,
          body: plain(record.body),
          ...resource,
          ...attributes(record.attributes),
        };
        if (record.traceId) event.trace_id = record.traceId;
        if (record.spanId) event.span_id = record.spanId;
        lines.push(JSON.stringify(event));
      }
    }
  }
  return lines;
}

function jsonLine(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Lines from a Vector `http` sink or Fluent Bit `http` output: newline-delimited JSON, a JSON
 * array, or plain text. JSON events are stored as one compact JSON object per line.
 */
export function bodyLines(body: string, contentType: string): string[] {
  const text = body.endsWith("\n") ? body.slice(0, -1) : body;
  if (text === "") return [];
  const type = contentType.split(";")[0].trim().toLowerCase();
  if (type === "application/json" && text.trimStart().startsWith("[")) {
    const parsed: unknown = parseJson(text);
    if (!Array.isArray(parsed)) throw new PayloadError("Expected a JSON array of events.");
    return parsed.map(jsonLine);
  }
  if (type === "application/json" || type === "application/x-ndjson" || type === "application/jsonl") {
    return text.split("\n").filter((line) => line.trim() !== "").map((line) => jsonLine(parseJson(line)));
  }
  return text.split(/\r?\n/);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) throw new PayloadError(`Body is not valid JSON: ${err.message}`);
    throw err;
  }
}
