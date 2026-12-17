"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogoMark } from "./logo";
import styles from "./top-bar.module.css";
import { UploadButton } from "./upload-button";

const NAV_ITEMS = [
  { href: "/", label: "Vault", matches: (path: string) => path === "/" || path.startsWith("/archives") },
  { href: "/search", label: "Search", matches: (path: string) => path.startsWith("/search") },
] as const;

export function TopBar() {
  const pathname = usePathname();
  return (
    <header className={styles.bar}>
      <a className={styles.skip} href="#main">
        Skip To Content
      </a>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand} aria-label="Ratcatcher home">
          <LogoMark />
          <span className={styles.brandText}>Ratcatcher</span>
        </Link>
        <nav className={styles.nav} aria-label="Main">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={styles.link}
              aria-current={item.matches(pathname) ? "page" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className={styles.actions}>
          {!pathname.startsWith("/search") && (
            <form action="/search" role="search" className={styles.quick}>
              <svg className={styles.quickIcon} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
              <label htmlFor="quick-search" className="sr-only">
                Search All Archives
              </label>
              <input
                id="quick-search"
                className={styles.quickInput}
                type="search"
                name="q"
                placeholder="connection refused"
                spellCheck={false}
                autoComplete="off"
                required
              />
            </form>
          )}
          <UploadButton />
        </div>
      </div>
    </header>
  );
}
