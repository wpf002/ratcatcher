export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="7" fill="var(--accent)" />
      <rect x="7" y="8" width="18" height="3.5" rx="1.75" fill="var(--accent-fg)" />
      <rect x="7" y="14.25" width="12" height="3.5" rx="1.75" fill="var(--accent-fg)" />
      <rect x="7" y="20.5" width="6" height="3.5" rx="1.75" fill="var(--accent-fg)" />
      <rect x="22" y="17" width="3.5" height="7" rx="1.75" fill="var(--accent-fg)" />
    </svg>
  );
}
