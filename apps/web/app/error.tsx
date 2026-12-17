"use client";

import styles from "./status.module.css";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="page">
      <div className={styles.wrap} role="alert">
        <p className="eyebrow">Error</p>
        <h1 className={styles.title}>Something Broke</h1>
        <p className={styles.body}>The server couldn&apos;t load this page. Check the server log, then try again.</p>
        {error.digest && <p className={styles.ref}>Reference {error.digest}</p>}
        <button type="button" className="btn btn-primary" onClick={reset}>
          Try Again
        </button>
      </div>
    </div>
  );
}
