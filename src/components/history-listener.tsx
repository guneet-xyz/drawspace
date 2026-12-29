"use client"

type Hold = (event: PopStateEvent) => void
let hold: Hold | null = null

// Browsers call these in the order they were added. This has to come before the
// router's own, which it only adds once the page has started up, so it is part
// of the root layout and doesn't wait for that.
if (typeof window !== "undefined")
  window.addEventListener("popstate", (event) => hold?.(event))

/** Lets one page look at Back and Forward before the router does. */
export function holdHistory(next: Hold) {
  hold = next
  return () => {
    if (hold === next) hold = null
  }
}

export function HistoryListener() {
  return null
}
