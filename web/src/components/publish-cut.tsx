import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { DownloadSimpleIcon, LockSimpleIcon } from "@phosphor-icons/react"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { UploadRow } from "@/components/uploads-button"
import type { Clip } from "@/lib/api"
import { useUploads } from "@/lib/edit-upload"

export function ExportLabel({ original = false }: { original?: boolean }) {
  return (
    <>
      <DownloadSimpleIcon />
      {original ? "Preview and save MP4" : "Export MP4"}
    </>
  )
}

function LibrarySaveStatus({
  id,
  uploads,
  onCancel,
}: {
  id: string
  uploads: ReturnType<typeof useUploads>
  onCancel: () => void
}) {
  const job = uploads.jobs.find((item) => item.id === id)

  if (!job)
    return (
      <p role="status">
        Check your library for this edit. Its upload is no longer listed in this
        browser.
      </p>
    )

  return (
    <>
      <UploadRow job={job} uploads={uploads} onCancel={onCancel} />
      {!job.url && (
        <p className="text-muted-foreground">
          Keep this tab open while saving. Resume from Uploads in your library
          without downloading the MP4 again.
        </p>
      )}
    </>
  )
}

export function PublishCut({
  file,
  preview,
  edited,
  clip,
  returnFocus,
  open,
  onOpenChange,
}: {
  file: File
  preview: string
  edited: boolean
  clip: Clip | null
  returnFocus: React.RefObject<HTMLButtonElement | null>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const download = React.useRef<HTMLAnchorElement>(null)
  const [requested, setRequested] = React.useState(false)

  const [title, setTitle] = React.useState(
    clip
      ? `${clip.title.slice(0, 94)} — cut`
      : file.name.replace(/\.mp4$/i, "").slice(0, 100)
  )

  const [description, setDescription] = React.useState(clip?.description ?? "")
  const uploads = useUploads()
  const cache = useQueryClient()
  const canSave = edited && !!uploads.account
  const action = requested ? "Retry library save" : "Save to device and library"

  const upload = useMutation({
    networkMode: "always",
    mutationFn: () =>
      uploads.enqueue(
        {
          title: title.trim(),
          description,
          category: clip?.category ?? "",
          recordedAt:
            clip?.recordedAt ?? new Date(file.lastModified).toISOString(),
          size: file.size,
        },
        file
      ),
    onSuccess: () =>
      cache.invalidateQueries({ queryKey: ["uploads", uploads.account] }),
  })

  function save() {
    if (!canSave || !download.current) return

    // Start the browser download in this click, never in the retryable queue.
    if (!requested) {
      download.current.click()
      setRequested(true)
    }

    upload.mutate()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        finalFocus={returnFocus}
        className="max-h-[94dvh] grid-cols-1 gap-0 overflow-auto overscroll-contain p-0 text-[13px] sm:max-w-xl lg:has-[aside]:max-w-[min(64rem,95vw)] lg:has-[aside]:grid-cols-[minmax(0,1fr)_27rem]"
      >
        <div className="col-span-full min-w-0 border-b py-3 pr-12 pl-4 sm:py-4 sm:pl-6">
          <DialogTitle className="text-lg font-semibold tracking-tight">
            {edited ? "Review your cut" : "Preview MP4"}
          </DialogTitle>
          <DialogDescription className="mt-1 text-[13px]/5">
            {canSave
              ? "Download your finished MP4 and keep a private copy in your library."
              : "Save this MP4 to your device. Your original stays unchanged."}
          </DialogDescription>
        </div>
        <div className="min-w-0 bg-stage p-4 sm:p-6">
          <div className="lg:sticky lg:top-6">
            <video
              aria-label="Exported cut preview"
              src={preview}
              controls
              playsInline
              preload="metadata"
              className="aspect-video max-h-[30dvh] w-full rounded-lg bg-black object-contain lg:max-h-[50dvh]"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium" title={file.name}>
                  {file.name}
                </p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  MP4 · {(file.size / 1048576).toFixed(1)} MiB
                </p>
              </div>
              <a
                ref={download}
                download={file.name}
                href={preview}
                className={buttonVariants({
                  variant: canSave ? "outline" : "default",
                })}
              >
                <DownloadSimpleIcon /> Save MP4
              </a>
            </div>
            {requested && (
              <p role="status" className="mt-3 text-muted-foreground">
                Download requested. Check your browser’s downloads or use Save
                MP4 to try again.
              </p>
            )}
          </div>
        </div>
        {canSave && (
          <aside className="grid min-w-0 grid-cols-1 content-start gap-4 border-t p-4 sm:p-6 lg:border-t-0 lg:border-l">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <LockSimpleIcon className="size-4 text-muted-foreground" />{" "}
              Private library
            </h3>
            {upload.data ? (
              <LibrarySaveStatus
                id={upload.data}
                uploads={uploads}
                onCancel={upload.reset}
              />
            ) : (
              <fieldset
                disabled={upload.isPending}
                className="grid min-w-0 gap-4"
              >
                <label className="grid gap-1.5 font-medium">
                  Video title
                  <Input
                    required
                    className="font-normal"
                    value={title}
                    maxLength={100}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="grid gap-1.5 font-medium">
                  Description
                  <Textarea
                    className="max-h-40 min-h-16 text-base font-normal sm:min-h-20 md:text-sm"
                    placeholder="Add a note about this edit (optional)"
                    value={description}
                    maxLength={10000}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
                {upload.error && (
                  <p role="alert" className="wrap-anywhere text-destructive">
                    {upload.error.message}
                  </p>
                )}
                <Button
                  disabled={!title.trim() || upload.isPending}
                  onClick={save}
                >
                  {upload.isPending ? "Saving…" : action}
                </Button>
              </fieldset>
            )}
          </aside>
        )}
      </DialogContent>
    </Dialog>
  )
}
