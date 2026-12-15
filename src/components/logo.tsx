import Link from "next/link"

import { cn } from "@/lib/utils"

export function Logo({
  compact = false,
  className,
  href = "/",
}: {
  compact?: boolean
  className?: string
  href?: string
}) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex items-center gap-2.5 font-semibold tracking-tight",
        className,
      )}
      aria-label="Drawspace home"
    >
      <svg
        width="32"
        height="32"
        viewBox="2 2 60 60"
        fill="none"
        aria-hidden="true"
        className="size-8 shrink-0 rounded-lg shadow-sm"
      >
        <rect width="60" height="60" x="2" y="2" fill="#5149ae" rx="15" />
        <rect width="60" height="56.5" x="2" y="2" fill="#6960d7" rx="15" />
        <path
          stroke="#fbfaf8"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="7.5"
          d="M45 30.5a14 14 0 0 1-14 14H19.5v-28H31"
        />
        <circle cx="40.9" cy="20.6" r="4.4" fill="#e4dffc" />
      </svg>
      {!compact && (
        <span className="text-lg">
          drawspace<span className="text-primary">.</span>
        </span>
      )}
    </Link>
  )
}
