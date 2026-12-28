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

/** `saving`: a short wait. `slow`: it goes on for too long. `failed`: it can't be saved now. */
export type LeaveStep = "saving" | "slow" | "failed"

export function LeaveDialog({
  step,
  reason,
  keptLocally,
  exporting,
  onExport,
  onStay,
  onLeave,
}: {
  step: LeaveStep | null
  reason: string
  keptLocally: boolean
  exporting: boolean
  onExport: () => void
  onStay: () => void
  onLeave: () => void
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
      <DialogContent className="max-w-md">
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
                : "You will leave as soon as this is done."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="max-sm:flex-col-reverse">
          {step !== "saving" && (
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
