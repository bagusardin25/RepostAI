import Link from "next/link";

export function BrandMark({
  href = "/",
  current = false,
  compact = false,
}: {
  href?: string;
  current?: boolean;
  /** On phones only the dot shows (the name stays for screen readers), so the app's four tabs fit. */
  compact?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`flex min-h-11 items-center gap-2 ${compact ? "min-w-11 justify-center sm:min-w-0 sm:justify-start" : ""}`}
    >
      <span className="brand-dot" aria-hidden="true" />
      <span
        className={`text-[0.9375rem] font-semibold tracking-tight text-[var(--fg-bright)] ${compact ? "sr-only sm:not-sr-only" : ""}`}
      >
        RepostAI
      </span>
    </Link>
  );
}
