"use client"

import { useEffect, useRef } from "react"

import { holdHistory } from "@/components/history-listener"

/**
 * Holds the browser's Back and Forward buttons while `mustHold` says so, and
 * calls `leave` with a function that continues to where they were going.
 * Leaving the site itself is not covered; that needs `beforeunload`.
 */
export function useHistoryGuard(
  mustHold: () => boolean,
  leave: (go: () => void) => void,
) {
  const latest = useRef({ mustHold, leave })
  useEffect(() => {
    latest.current = { mustHold, leave }
  })
  useEffect(() => {
    const { pathname, href } = window.location
    const state = window.history.state
    return holdHistory((event) => {
      if (window.location.pathname === pathname) return
      if (!latest.current.mustHold()) return
      // The browser has already moved. Without this event the router doesn't
      // follow, so the page stays; putting its address on top again means that
      // going back once continues to the page that was asked for.
      event.stopImmediatePropagation()
      window.history.pushState(state, "", href)
      latest.current.leave(() => window.history.back())
    })
  }, [])
}
