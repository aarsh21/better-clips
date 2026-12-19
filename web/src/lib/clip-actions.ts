import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { api, type Clip } from "@/lib/api"
import { CLIPS_KEY, updateClips } from "@/lib/clips"

export type ClipNav = {
  onClose: () => void
  onNavigate: (clip: Clip, step: number) => void
  hasPrev: boolean
  hasNext: boolean
}

export const editorUrl = (clip: Clip) =>
  `/apps/?edit=${encodeURIComponent(clip.id)}`

/* The editor also accepts a local MP4 when automatic import isn't available. */
export const canEditClip = (clip: Clip) =>
  clip.videoId === null ||
  (clip.madeForKids === false &&
    (clip.privacy === "unlisted" || clip.privacy === "public"))

export function clipVisibility(clip: Clip) {
  if (clip.videoId === null) return "Private"

  if (clip.privacy === "unlisted") return "Unlisted"

  if (clip.privacy === "public") return "Public"

  if (clip.privacy === "private") return "Private"

  return "Visibility unknown"
}

type Change =
  { kind: "rename"; clip: Clip; title: string } | { kind: "delete"; clip: Clip }

export function useClipChange() {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async (change: Change) => {
      const { clip } = change

      if (change.kind === "rename") await api.renameClip(clip.id, change.title)
      else await api.deleteClip(clip.id)
    },
    onSuccess: async (_, change) => {
      await qc.cancelQueries({ queryKey: CLIPS_KEY })
      updateClips(qc, (clips) =>
        change.kind === "rename"
          ? clips.map((c) =>
              c.key === change.clip.key ? { ...c, title: change.title } : c
            )
          : clips.filter((c) => c.key !== change.clip.key)
      )

      if (change.kind === "delete")
        void qc.invalidateQueries({ queryKey: ["me"] })

      if (change.clip.videoId !== null)
        toast.success(
          change.kind === "rename"
            ? "Renamed in library"
            : "Removed from library",
          {
            description: "The video on YouTube hasn’t changed.",
          }
        )
      else
        toast.success(
          change.kind === "rename"
            ? "Clip renamed"
            : "Deleted from Better Clips"
        )
    },
    onError: (error) => toast.error(error.message),
  })
}
