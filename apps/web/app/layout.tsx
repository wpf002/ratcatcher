import type { Metadata } from "next";
import { compressionRatio } from "@ratcatcher/vault";
import { Geist, Geist_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Sidebar } from "@/components/sidebar";
import { UploadProvider } from "@/components/upload-provider";
import { formatRatio } from "@/lib/format";
import { getVault } from "@/lib/vault-instance";
import "./globals.css";
import styles from "./layout.module.css";

const text = Geist({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-geist" });
const mono = Geist_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: { default: "Ratcatcher", template: "%s · Ratcatcher" },
  description: "Lossless log compression you can search without unpacking.",
};

function sidebarArchives() {
  return getVault()
    .list()
    .archives.map((meta) => ({ id: meta.id, name: meta.name, ratio: formatRatio(compressionRatio(meta.rawBytes, meta.packedBytes)) }));
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${mono.variable}`}>
      <body>
        <UploadProvider>
          <div className={styles.shell}>
            <Sidebar archives={sidebarArchives()} />
            <main id="main" className={styles.main}>
              {children}
            </main>
          </div>
        </UploadProvider>
      </body>
    </html>
  );
}
