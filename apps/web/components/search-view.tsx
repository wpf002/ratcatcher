"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useRef, useState } from "react";
import { formatBytes, formatCount, formatMs, formatPercent } from "@/lib/format";
import { splitMatches } from "@/lib/highlight";
import { detectLevel } from "@/lib/log-level";
import { responseError } from "@/lib/response-error";
import { scopeFilter } from "@/lib/search-scope";
import { fromLocalInput, isTimePreset, resolveRange, TIME_PRESETS, type TimePresetKey } from "@/lib/time-range";
import { InfoTip } from "./info-tip";
import { UploadButton } from "./upload-button";
import styles from "./search-view.module.css";

interface ArchiveOption {
  id: string;
  name: string;
  stream: string;
}

export interface SearchState {
  phrase: string;
  ignoreCase: boolean;
  /** `a:<archive id>`, `s:<stream>`, or empty for everything. */
  scope: string;
  timeKey: TimePresetKey;
  /** datetime-local values, used when timeKey is custom. */
  fromLocal: string;
  toLocal: string;
}

interface SearchHit {
  archiveId: string;
  archiveName: string;
  line: number;
  text: string;
}

interface SearchResult {
  perArchive: unknown[];
  phrase: string;
  fields: { key: string; value: string }[];
  ignoreCase: boolean;
  hits: SearchHit[];
  openedBytes: number;
  rawBytes: number;
  truncated: boolean;
  ms: number;
}

const EVERYTHING = "";
const MAX_PHRASE_LENGTH = 1024;

function Highlighted({ text, phrase, ignoreCase }: { text: string; phrase: string; ignoreCase: boolean }) {
  return (
    <>
      {splitMatches(text, phrase, ignoreCase).map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
      )}
    </>
  );
}

const LEVEL_LABELS = { error: "Error", warn: "Warn", info: "Info", debug: "Debug" } as const;

/** What to mark in each line: the phrase, or the longest field value when only fields were given. */
function highlightTerm(result: SearchResult): string {
  if (result.phrase !== "") return result.phrase;
  return result.fields.map((field) => field.value).sort((a, b) => b.length - a.length)[0] ?? "";
}

function Results({ result, single }: { result: SearchResult; single: boolean }) {
  if (result.hits.length === 0) {
    return (
      <div className={`panel ${styles.empty}`}>
        <p className={styles.emptyTitle}>No Matches</p>
        <p>Try fewer words, a wider time range, or Ignore Case.</p>
      </div>
    );
  }
  const term = highlightTerm(result);
  return (
    <div className={`panel ${styles.resultsPanel} ${single ? styles.single : ""}`}>
      <div className={styles.columns} aria-hidden="true">
        <span />
        <span>Level</span>
        {!single && <span>Archive</span>}
        <span className={styles.lineNoHead}>Line</span>
        <span>Message</span>
      </div>
      <ol className={styles.results} aria-label="Matching lines">
        {result.hits.map((hit) => {
          const level = detectLevel(hit.text);
          return (
            <li key={`${hit.archiveId}:${hit.line}`} className={`${styles.line} ${level ? styles[level] : ""}`}>
              <span className={styles.marker} aria-hidden="true" />
              <span className={styles.level}>{level ? LEVEL_LABELS[level] : ""}</span>
              {!single && (
                <Link className={styles.source} href={`/archives/${hit.archiveId}`} title={hit.archiveName}>
                  {hit.archiveName}
                </Link>
              )}
              <span className={styles.lineNo}>{formatCount(hit.line)}</span>
              <span className={styles.text}>
                <Highlighted text={hit.text} phrase={term} ignoreCase={result.ignoreCase} />
              </span>
            </li>
          );
        })}
      </ol>
      {result.truncated && (
        <p className={styles.truncated}>Showing the first {formatCount(result.hits.length)} lines. Add words to narrow it down.</p>
      )}
    </div>
  );
}

function Summary({ result, archiveCount }: { result: SearchResult; archiveCount: number }) {
  const share = result.rawBytes > 0 ? result.openedBytes / result.rawBytes : 0;
  return (
    <div className={styles.summary} aria-live="polite">
      <span className={styles.summaryCount}>
        <span className="num">{formatCount(result.hits.length)}</span> {result.hits.length === 1 ? "match" : "matches"}
      </span>
      <span className={styles.readBar}>
        <span className={styles.readTrack} aria-hidden="true">
          <span className={styles.readFill} style={{ transform: `scaleX(${Math.min(share, 1)})` }} />
        </span>
        <span className="num">
          Read {formatPercent(result.openedBytes, result.rawBytes)} of {formatBytes(result.rawBytes)}
        </span>
      </span>
      <span className="num">
        {formatCount(result.perArchive.length)} of {formatCount(archiveCount)}{" "}
        {archiveCount === 1 ? "archive" : "archives"}
      </span>
      <span className="num">{formatMs(result.ms)}</span>
    </div>
  );
}

function searchUrl(state: SearchState, range: { from?: string; to?: string }): string {
  const params = new URLSearchParams({ q: state.phrase });
  if (state.ignoreCase) params.set("i", "1");
  if (state.scope.startsWith("a:")) params.set("a", state.scope.slice(2));
  if (state.scope.startsWith("s:")) params.set("s", state.scope.slice(2));
  if (state.timeKey !== "any") params.set("t", state.timeKey);
  if (state.timeKey === "custom" && range.from) params.set("from", range.from);
  if (state.timeKey === "custom" && range.to) params.set("to", range.to);
  return `/search?${params.toString()}`;
}

function archivesInScope(archives: ArchiveOption[], scope: string): number {
  if (scope.startsWith("a:")) return 1;
  if (scope.startsWith("s:")) return archives.filter((archive) => archive.stream === scope.slice(2)).length;
  return archives.length;
}

function SyntaxTip() {
  return (
    <InfoTip label="Search syntax">
      Words match as one exact phrase. <code>key=value</code> matches a JSON or logfmt field, and dots reach into
      nested JSON: <code>http.status=500</code>. Quote a term to search for it literally.
    </InfoTip>
  );
}

export function SearchView(props: {
  archives: ArchiveOption[];
  streams: string[];
  initial: SearchState;
  initialResult: SearchResult | null;
}) {
  const router = useRouter();
  const [state, setState] = useState<SearchState>(props.initial);
  const [result, setResult] = useState<SearchResult | null>(props.initialResult);
  const [resultScope, setResultScope] = useState(props.initial.scope);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const update = (change: Partial<SearchState>) => setState((current) => ({ ...current, ...change }));

  const run = useCallback(
    async (query: SearchState) => {
      if (query.phrase.trim() === "") {
        setError("Type a phrase or a field=value filter.");
        inputRef.current?.focus();
        return;
      }
      const range = resolveRange(query.timeKey, Date.now(), {
        from: fromLocalInput(query.fromLocal),
        to: fromLocalInput(query.toLocal),
      });
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      setLoading(true);
      setError(null);
      router.replace(searchUrl(query, range), { scroll: false });
      try {
        const response = await fetch("/api/search", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ phrase: query.phrase, ignoreCase: query.ignoreCase, ...scopeFilter(query.scope), ...range }),
          signal: controller.signal,
        });
        if (!response.ok) {
          setError(await responseError(response));
          return;
        }
        setResult((await response.json()) as SearchResult);
        setResultScope(query.scope);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Search failed.");
      } finally {
        if (requestRef.current === controller) setLoading(false);
      }
    },
    [router],
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(state);
  }

  if (props.archives.length === 0) {
    return (
      <>
        <header className="pageHead">
          <h1 className="pageTitle">Search</h1>
        </header>
        <div className={`panel ${styles.empty}`}>
          <p className={styles.emptyTitle}>Nothing To Search Yet</p>
          <p>Upload a log or point a shipper at the ingest API.</p>
          <UploadButton label="Upload Log" />
        </div>
      </>
    );
  }

  return (
    <>
      <header className="pageHead">
        <h1 className="pageTitle">Search</h1>
      </header>
      <form className={`panel ${styles.form}`} onSubmit={submit} role="search">
        <label className={styles.query}>
          <span className="sr-only">Phrase or field filters</span>
          <svg className={styles.queryIcon} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className={styles.input}
            type="search"
            value={state.phrase}
            maxLength={MAX_PHRASE_LENGTH}
            placeholder="service=api connection refused"
            spellCheck={false}
            autoComplete="off"
            autoFocus={props.initial.phrase === ""}
            aria-invalid={error !== null}
            aria-describedby={error ? "search-error" : undefined}
            onChange={(event) => update({ phrase: event.target.value })}
          />
          <span className={styles.syntax}>
            <SyntaxTip />
          </span>
        </label>
        <div className={styles.controls}>
          <label className={styles.scope}>
            <span className="sr-only">Scope</span>
            <select className={styles.select} value={state.scope} onChange={(event) => update({ scope: event.target.value })}>
              <option value={EVERYTHING}>All Archives ({formatCount(props.archives.length)})</option>
              {props.streams.length > 1 && (
                <optgroup label="Streams">
                  {props.streams.map((stream) => (
                    <option key={stream} value={`s:${stream}`}>
                      {stream}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Archives">
                {props.archives.map((archive) => (
                  <option key={archive.id} value={`a:${archive.id}`}>
                    {archive.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <label className={styles.time}>
            <span className="sr-only">Time range</span>
            <select
              className={styles.select}
              value={state.timeKey}
              onChange={(event) => isTimePreset(event.target.value) && update({ timeKey: event.target.value })}
            >
              {TIME_PRESETS.map((preset) => (
                <option key={preset.key} value={preset.key}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>
          {state.timeKey === "custom" && (
            <>
              <label className={styles.when}>
                <span className="sr-only">From</span>
                <input
                  className={styles.dateInput}
                  type="datetime-local"
                  value={state.fromLocal}
                  aria-label="From"
                  onChange={(event) => update({ fromLocal: event.target.value })}
                />
              </label>
              <label className={styles.when}>
                <span className="sr-only">To</span>
                <input
                  className={styles.dateInput}
                  type="datetime-local"
                  value={state.toLocal}
                  aria-label="To"
                  onChange={(event) => update({ toLocal: event.target.value })}
                />
              </label>
            </>
          )}
          <label className={styles.check}>
            <input type="checkbox" checked={state.ignoreCase} onChange={(event) => update({ ignoreCase: event.target.checked })} />
            Ignore Case
          </label>
          <button type="submit" className={`btn btn-primary ${styles.submit}`}>
            Run
            <kbd className={styles.kbd} aria-hidden="true">
              ↵
            </kbd>
          </button>
        </div>
      </form>
      {error && (
        <p id="search-error" className={styles.formError} role="alert">
          {error}
        </p>
      )}
      <div className={`${styles.output} ${loading ? styles.loading : ""}`} aria-busy={loading}>
        {result && (
          <>
            <Summary result={result} archiveCount={archivesInScope(props.archives, resultScope)} />
            <Results result={result} single={resultScope.startsWith("a:") || props.archives.length === 1} />
          </>
        )}
      </div>
    </>
  );
}
