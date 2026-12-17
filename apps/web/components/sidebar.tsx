"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LogoMark } from "./logo";
import styles from "./sidebar.module.css";
import { UploadButton } from "./upload-button";

export interface SidebarArchive {
  id: string;
  name: string;
  ratio: string;
}

const ICON_PROPS = { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": true } as const;
const STROKE = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const NAV_ITEMS: { href: string; label: string; icon: ReactNode; matches: (path: string) => boolean }[] = [
  {
    href: "/",
    label: "Overview",
    matches: (path) => path === "/",
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M2.5 13.5V8M6.2 13.5V4.5M9.8 13.5V6.5M13.5 13.5v-11" {...STROKE} />
      </svg>
    ),
  },
  {
    href: "/search",
    label: "Search",
    matches: (path) => path.startsWith("/search"),
    icon: (
      <svg {...ICON_PROPS}>
        <circle cx="7" cy="7" r="4.5" {...STROKE} />
        <path d="m10.5 10.5 3 3" {...STROKE} />
      </svg>
    ),
  },
  {
    href: "/settings",
    label: "Settings",
    matches: (path) => path.startsWith("/settings"),
    icon: (
      <svg {...ICON_PROPS}>
        <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" {...STROKE} />
        <circle cx="10" cy="4.5" r="1.5" {...STROKE} />
        <circle cx="6" cy="11.5" r="1.5" {...STROKE} />
      </svg>
    ),
  },
];

export interface SidebarAccount {
  name: string;
  email: string;
}

export function Sidebar({ archives, account }: { archives: SidebarArchive[]; account: SidebarAccount | null }) {
  const pathname = usePathname();
  return (
    <aside className={styles.sidebar}>
      <a className={styles.skip} href="#main">
        Skip To Content
      </a>
      <div className={styles.top}>
        <Link href="/" className={styles.brand} aria-label="Ratcatcher home">
          <LogoMark size={24} />
          <span className={styles.brandText}>Ratcatcher</span>
        </Link>
        <div className={styles.upload}>
          <UploadButton />
        </div>
      </div>
      <nav className={styles.nav} aria-label="Main">
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={styles.link}
            aria-current={item.matches(pathname) ? "page" : undefined}
          >
            {item.icon}
            {item.label}
          </Link>
        ))}
      </nav>
      {archives.length > 0 && (
        <section className={styles.archives} aria-labelledby="sidebar-archives">
          <h2 id="sidebar-archives" className={styles.sectionLabel}>
            Archives <span className="num">{archives.length}</span>
          </h2>
          <ul className={styles.archiveList}>
            {archives.map((archive) => {
              const href = `/archives/${archive.id}`;
              return (
                <li key={archive.id}>
                  <Link
                    href={href}
                    className={styles.archiveLink}
                    aria-current={pathname === href ? "page" : undefined}
                    title={archive.name}
                  >
                    <span className={styles.archiveName}>{archive.name}</span>
                    <span className={`${styles.archiveRatio} num`}>{archive.ratio}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {account && (
        <footer className={styles.account}>
          <span className={styles.accountName} title={account.email}>
            {account.name}
          </span>
          <Link className={styles.link} href="/api/auth/signout" prefetch={false}>
            Sign Out
          </Link>
        </footer>
      )}
    </aside>
  );
}
