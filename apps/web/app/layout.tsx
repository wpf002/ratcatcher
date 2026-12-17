import type { Metadata } from "next";
import { compressionRatio } from "@ratcatcher/vault";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Sidebar } from "@/components/sidebar";
import { UploadProvider } from "@/components/upload-provider";
import { formatRatio } from "@/lib/format";
import { authOptions } from "@/lib/auth";
import { getViewer, type Viewer, visibleArchives } from "@/lib/viewer";
import "./globals.css";
import styles from "./layout.module.css";

const text = Geist({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-geist" });
const mono = Geist_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-geist-mono" });

/** Every page depends on who is signed in. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Ratcatcher", template: "%s · Ratcatcher" },
  description: "Lossless log compression you can search without unpacking.",
};

function sidebarArchives(viewer: Viewer | null) {
  if (!viewer) return [];
  return visibleArchives(viewer).map((meta) => ({ id: meta.id, name: meta.name, ratio: formatRatio(compressionRatio(meta.rawBytes, meta.packedBytes)) }));
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const viewer = await getViewer();
  const account = viewer && authOptions() ? { name: viewer.name, email: viewer.email } : null;
  return (
    <html lang="en" className={`${text.variable} ${mono.variable}`}>
      <body>
        <UploadProvider>
          <div className={styles.shell}>
            <Sidebar archives={sidebarArchives(viewer)} account={account} />
            <main id="main" className={styles.main}>
              {children}
            </main>
          </div>
        </UploadProvider>
      </body>
    </html>
  );
}
