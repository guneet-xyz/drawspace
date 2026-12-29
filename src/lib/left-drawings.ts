import { useEffect } from "react"
import { toast } from "sonner"

/** A drawing that was left before its last edit was saved. */
export type LeftDrawing = {
  drawingId?: string
  workspaceId?: string
  userId?: string
  /** Nobody here may hear about it any more, and nothing more is sent. */
  isForgotten: boolean
}

const left = new Set<LeftDrawing>()
const CHANNEL = "drawspace:account"
let otherTabs: BroadcastChannel | null = null

export const leftMessage = (drawingId?: string) => `left:${drawingId}`

export function rememberLeft(drawing: LeftDrawing) {
  left.add(drawing)
  if (otherTabs || typeof BroadcastChannel === "undefined") return
  otherTabs = new BroadcastChannel(CHANNEL)
  otherTabs.onmessage = ({ data }) => forgetOtherAccounts(data)
}

/** After signing out, or when a drawing is deleted. Removes the messages too. */
export function forgetLeft(isGone: (drawing: LeftDrawing) => boolean) {
  for (const drawing of left) {
    if (!isGone(drawing)) continue
    drawing.isForgotten = true
    left.delete(drawing)
    toast.dismiss(leftMessage(drawing.drawingId))
  }
}

function forgetOtherAccounts(userId: string | null) {
  forgetLeft((drawing) => drawing.userId !== userId)
}

/** Tells all tabs who is signed in now, or that nobody is. */
export function announceAccount(userId: string | null) {
  forgetOtherAccounts(userId)
  if (typeof BroadcastChannel === "undefined") return
  const channel = new BroadcastChannel(CHANNEL)
  channel.postMessage(userId)
  channel.close()
}

/** Leave `userId` out on pages that don't know who is signed in. */
export function useAnnounceAccount(userId?: string | null) {
  useEffect(() => {
    if (userId !== undefined) announceAccount(userId)
  }, [userId])
}
