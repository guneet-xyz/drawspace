export const THEME_STORAGE_KEY = "drawspace:theme"
/** Copy of an explicit choice, so the server can send a matching color-scheme. */
export const THEME_COOKIE = "drawspace_theme"

export type ThemePreference = "system" | "light" | "dark"
export type ResolvedTheme = "light" | "dark"

export const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: "#6960d7",
  dark: "#1a1820",
}

export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system"
}

export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
): ResolvedTheme {
  if (preference === "system") return systemDark ? "dark" : "light"
  return preference
}

/**
 * Runs inline in <head> so the right theme is in place before the first paint.
 * Must agree with parseThemePreference and resolveTheme. The theme-color tag is
 * created here, not by Next's viewport, because React would add a second tag
 * when hydrating one whose content had changed.
 */
export const THEME_INIT_SCRIPT = `(function(){var p=null;try{p=localStorage.getItem("${THEME_STORAGE_KEY}")}catch(e){}var d=p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";var m=document.createElement("meta");m.name="theme-color";m.content=d?"${THEME_COLORS.dark}":"${THEME_COLORS.light}";document.head.appendChild(m)})()`
