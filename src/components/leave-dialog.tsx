"use client"

import { Download, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

/**
 * `saving`: waits until it is saved. `shortly`: only waits for a moment, because
 * a copy is kept. `slow`: it goes on for too long. `failed`: it can't be saved now.
 */
export type LeaveStep = "saving" | "shortly" | "slow" | "failed"

export function LeaveDialog({
  step,
  reason,
  keptLocally,
  exporting,
  onExport,
  onStay,
  onLeave,
  onOpenFocus,
  onCloseFocus,
}: {
  step: LeaveStep | null
  reason: string
  keptLocally: boolean
  exporting: boolean
  onExport: () => void
  onStay: () => void
  onLeave: () => void
  /** Just before the dialog takes the focus, and when it gives it back. */
  onOpenFocus: () => void
  onCloseFocus: () => void
}) {
  const consequence = keptLocally
    ? "A copy is kept in this browser. You can continue with it when you open this drawing here again."
    : "If you leave now, you will lose them."
  return (
    <Dialog
      open={step !== null}
      onOpenChange={(open) => {
        if (!open) onStay()
      }}
    >
      {/* With large text on a small screen, this scrolls and its buttons wrap. */}
      <DialogContent
        className="max-h-[calc(100dvh-min(2rem,10vmin))] w-[calc(100%-min(2rem,10vw))] max-w-md overflow-y-auto p-[min(1.5rem,8vw)] [&_[data-slot=button]]:h-auto [&_[data-slot=button]]:min-h-10 [&_[data-slot=button]]:shrink [&_[data-slot=button]]:whitespace-normal"
        onOpenAutoFocus={onOpenFocus}
        onKeyUp={(event) => {
          // From the last button to the first, the dialog doesn't scroll along.
          if (event.key === "Tab")
            (event.target as Element).scrollIntoView({ block: "nearest" })
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onCloseFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {step !== "failed" && (
              <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
            )}
            {step === "failed"
              ? "Your latest changes are not saved"
              : step === "slow"
                ? "Still saving your changes"
                : "Saving your changes…"}
          </DialogTitle>
          <DialogDescription role="status">
            {step === "failed"
              ? `${reason} ${consequence}`.trim()
              : step === "slow"
                ? `This is taking longer than usual. You will leave as soon as it is done. ${keptLocally ? consequence : "If you leave now, you may lose them."}`
                : step === "shortly"
                  ? "You will leave in a few seconds. If this takes longer, saving continues after you leave."
                  : "You will leave as soon as this is done."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="max-sm:flex-col-reverse sm:flex-wrap">
          {(step === "slow" || step === "failed") && (
            <>
              <Button variant="ghost" onClick={onLeave}>
                Leave without saving
              </Button>
              <Button variant="outline" onClick={onExport} disabled={exporting}>
                <Download />
                Export backup
              </Button>
            </>
          )}
          <Button onClick={onStay}>Stay</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
