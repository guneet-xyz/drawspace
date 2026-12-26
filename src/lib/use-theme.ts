"use client"

import { useSyncExternalStore } from "react"

import {
  parseThemePreference,
  resolveTheme,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
} from "@/lib/theme"

const DARK_QUERY = "(prefers-color-scheme: dark)"
const listeners = new Set<() => void>()
// Keeps the choice for this page when the browser refuses to store it.
let unstored: ThemePreference | null = null

function getPreference(): ThemePreference {
  if (unstored) return unstored
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return "system"
  }
}

function getResolved(): ResolvedTheme {
  return resolveTheme(getPreference(), window.matchMedia(DARK_QUERY).matches)
}

function apply() {
  const theme = getResolved()
  document.documentElement.dataset.theme = theme
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement("meta")
    meta.name = "theme-color"
    document.head.appendChild(meta)
  }
  meta.content = THEME_COLORS[theme]
  listeners.forEach((listener) => listener())
}

function onStorage(event: StorageEvent) {
  // A null key means another tab cleared all storage.
  if (event.key !== null && event.key !== THEME_STORAGE_KEY) return
  unstored = null
  apply()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.matchMedia(DARK_QUERY).addEventListener("change", apply)
    window.addEventListener("storage", onStorage)
    // Pages restored by the Back button may have missed both events.
    window.addEventListener("pageshow", apply)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.matchMedia(DARK_QUERY).removeEventListener("change", apply)
      window.removeEventListener("storage", onStorage)
      window.removeEventListener("pageshow", apply)
    }
  }
}

export function setThemePreference(preference: ThemePreference) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, preference)
    unstored = null
  } catch {
    unstored = preference
  }
  apply()
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, getPreference, () => "system")
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, getResolved, () => "light")
}
