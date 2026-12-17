import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyLines, otlpLines, PayloadError } from "../src/events.ts";

test("Vector and Fluent Bit bodies become one line per event", () => {
  const ndjson = '{"message":"a","host":"h1"}\n{"message":"b"}\n';
  assert.deepEqual(bodyLines(ndjson, "application/x-ndjson"), ['{"message":"a","host":"h1"}', '{"message":"b"}']);
  assert.deepEqual(bodyLines('[{"log":"x"},{"log":"y"}]', "application/json"), ['{"log":"x"}', '{"log":"y"}']);
  assert.deepEqual(bodyLines("plain one\r\nplain two\n", "text/plain"), ["plain one", "plain two"]);
  assert.deepEqual(bodyLines("", "text/plain"), []);
  assert.throws(() => bodyLines("{nope", "application/json"), PayloadError);
});

test("OTLP log records flatten into JSON lines with their time, severity and attributes", () => {
  const lines = otlpLines({
    resourceLogs: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout" } }] },
        scopeLogs: [
          {
            logRecords: [
              {
                timeUnixNano: "1765879200000000000",
                severityText: "ERROR",
                body: { stringValue: "card declined" },
                attributes: [{ key: "retries", value: { intValue: "3" } }],
                traceId: "5b8efff798038103d269b633813fc60c",
              },
            ],
          },
        ],
      },
    ],
  });
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    {
      timestamp: "2025-12-16T10:00:00.000Z",
      severity: "ERROR",
      body: "card declined",
      "service.name": "checkout",
      retries: 3,
      trace_id: "5b8efff798038103d269b633813fc60c",
    },
  ]);
  assert.throws(() => otlpLines({ resourceLogs: "x" }), PayloadError);
});
