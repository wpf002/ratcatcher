"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useRef, useState } from "react";
import { formatBytes, formatCount, formatMs, formatPercent } from "@/lib/format";
import { splitMatches } from "@/lib/highlight";
import { detectLevel } from "@/lib/log-level";
import { UploadButton } from "./upload-button";
import styles from "./search-view.module.css";

interface ArchiveOption {
  id: string;
  name: string;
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
  ignoreCase: boolean;
  hits: SearchHit[];
  openedBytes: number;
  rawBytes: number;
  truncated: boolean;
  ms: number;
}

const ALL_ARCHIVES = "";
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

function Results({ result, single }: { result: SearchResult; single: boolean }) {
  if (result.hits.length === 0) {
    return (
      <div className={`panel ${styles.empty}`}>
        <p className={styles.emptyTitle}>No Matches</p>
        <p>Phrases match exactly. Try fewer words or turn on Ignore Case.</p>
      </div>
    );
  }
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
                <Highlighted text={hit.text} phrase={result.phrase} ignoreCase={result.ignoreCase} />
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

export function SearchView(props: {
  archives: ArchiveOption[];
  initialPhrase: string;
  initialIgnoreCase: boolean;
  initialArchiveId: string;
  initialResult: SearchResult | null;
}) {
  const router = useRouter();
  const [phrase, setPhrase] = useState(props.initialPhrase);
  const [ignoreCase, setIgnoreCase] = useState(props.initialIgnoreCase);
  const [archiveId, setArchiveId] = useState(props.initialArchiveId);
  const [result, setResult] = useState<SearchResult | null>(props.initialResult);
  const [resultScope, setResultScope] = useState(props.initialArchiveId);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);

  const run = useCallback(
    async (query: { phrase: string; ignoreCase: boolean; archiveId: string }) => {
      if (query.phrase === "") {
        setError("Type a phrase to search for.");
        inputRef.current?.focus();
        return;
      }
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ q: query.phrase });
      if (query.ignoreCase) params.set("i", "1");
      if (query.archiveId) params.set("a", query.archiveId);
      router.replace(`/search?${params.toString()}`, { scroll: false });
      try {
        const response = await fetch("/api/search", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            phrase: query.phrase,
            ignoreCase: query.ignoreCase,
            ...(query.archiveId ? { archiveIds: [query.archiveId] } : {}),
          }),
          signal: controller.signal,
        });
        const body: unknown = await response.json();
        if (!response.ok) {
          const message =
            body && typeof body === "object" && "error" in body && typeof body.error === "string"
              ? body.error
              : `Search failed (${response.status}).`;
          setError(message);
          return;
        }
        setResult(body as SearchResult);
        setResultScope(query.archiveId);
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
    void run({ phrase, ignoreCase, archiveId });
  }

  if (props.archives.length === 0) {
    return (
      <>
        <header className="pageHead">
          <h1 className="pageTitle">Search</h1>
        </header>
        <div className={`panel ${styles.empty}`}>
          <p className={styles.emptyTitle}>Nothing To Search Yet</p>
          <p>Upload a log and it&apos;s searchable as soon as it&apos;s packed.</p>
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
          <span className="sr-only">Phrase</span>
          <svg className={styles.queryIcon} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className={styles.input}
            type="search"
            value={phrase}
            maxLength={MAX_PHRASE_LENGTH}
            placeholder="connection refused"
            spellCheck={false}
            autoComplete="off"
            autoFocus={props.initialPhrase === ""}
            aria-invalid={error !== null}
            aria-describedby={error ? "search-error" : undefined}
            onChange={(event) => setPhrase(event.target.value)}
          />
        </label>
        <div className={styles.controls}>
          <label className={styles.scope}>
            <span className="sr-only">Archive</span>
            <select className={styles.select} value={archiveId} onChange={(event) => setArchiveId(event.target.value)}>
              <option value={ALL_ARCHIVES}>All Archives ({formatCount(props.archives.length)})</option>
              {props.archives.map((archive) => (
                <option key={archive.id} value={archive.id}>
                  {archive.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.check}>
            <input type="checkbox" checked={ignoreCase} onChange={(event) => setIgnoreCase(event.target.checked)} />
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
            <Summary result={result} archiveCount={resultScope === ALL_ARCHIVES ? props.archives.length : 1} />
            <Results result={result} single={resultScope !== ALL_ARCHIVES || props.archives.length === 1} />
          </>
        )}
      </div>
    </>
  );
}
