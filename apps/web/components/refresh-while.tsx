"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_EVERY_MS = 2000;

/** Re-renders the server page on an interval while `active`, e.g. while baselines are still being measured. */
export function RefreshWhile({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => router.refresh(), REFRESH_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [active, router]);
  return null;
}
