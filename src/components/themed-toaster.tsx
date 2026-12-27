"use client"

import { Toaster } from "sonner"

import { useResolvedTheme, useThemeOnMount } from "@/lib/use-theme"

export function ThemedToaster() {
  useThemeOnMount()
  return (
    <Toaster
      theme={useResolvedTheme()}
      richColors
      position="bottom-right"
      closeButton
    />
  )
}
