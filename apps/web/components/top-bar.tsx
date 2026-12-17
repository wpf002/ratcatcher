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
          <span className={styles.brandText}>ratcatcher</span>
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
          <UploadButton />
        </div>
      </div>
    </header>
  );
}
