"use client"

import { Toaster } from "sonner"

import { useResolvedTheme } from "@/lib/use-theme"

export function ThemedToaster() {
  return (
    <Toaster
      theme={useResolvedTheme()}
      richColors
      position="bottom-right"
      closeButton
    />
  )
}
