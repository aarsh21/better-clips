import {
  ArrowUpRightIcon,
  CheckCircleIcon,
  CloudArrowUpIcon,
} from "@phosphor-icons/react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTrigger,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { useUploads, type Upload } from "@/lib/edit-upload"

export function UploadsButton() {
  const uploads = useUploads()
  const pending = uploads.jobs.filter((job) => !job.url)
  const paused = pending.filter((job) => !job.active).length

  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className="max-sm:size-9 max-sm:p-0"
          />
        }
      >
        <CloudArrowUpIcon
          className={pending.length ? "size-4 text-primary" : "size-4"}
        />
        <span className="tabular-nums max-sm:sr-only">
          Uploads {pending.length || null}
          {paused > 0 && (
            <span className="text-muted-foreground"> · {paused} paused</span>
          )}
        </span>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 text-[13px] sm:max-w-[30rem]">
        <DialogHeader className="p-5 sm:p-6">
          <DialogTitle className="pr-7 text-xl font-semibold tracking-tight">
            Library uploads
          </DialogTitle>
          <DialogDescription className="text-[13px]/5 text-pretty">
            {pending.length
              ? "Keep the tab that started the upload open. Resume retries only the library copy, not your download."
              : "Finished edits you save to your private library from this browser appear here."}
          </DialogDescription>
        </DialogHeader>
        {uploads.error ? (
          <p role="alert" className="px-5 pb-5 text-destructive sm:px-6">
            Can’t read browser storage.
          </p>
        ) : (
          !uploads.jobs.length && (
            <p className="flex flex-col items-center gap-3 border-t py-9 text-center text-sm font-medium">
              <CloudArrowUpIcon className="size-7 text-muted-foreground" />
              No uploads on this device
            </p>
          )
        )}
        {uploads.jobs.length > 0 && (
          <div className="grid gap-4 overflow-y-auto overscroll-contain px-5 pb-5 sm:px-6 sm:pb-6">
            {uploads.jobs.map((job) => (
              <UploadRow key={job.id} job={job} uploads={uploads} />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function UploadStatus({ job }: { job: Upload }) {
  if (job.url)
    return (
      <>
        <CheckCircleIcon weight="fill" className="size-4 text-primary" /> Saved
        privately
      </>
    )

  const phase = !job.active
    ? "Paused"
    : job.percent === 100
      ? "Finishing"
      : "Uploading"

  return (
    <>
      {phase} · {job.percent}%
    </>
  )
}

export function UploadRow({
  job,
  uploads,
  onCancel,
}: {
  job: Upload
  uploads: ReturnType<typeof useUploads>
  onCancel?: () => void
}) {
  async function cancel() {
    try {
      await uploads.remove(job.id)

      if (!job.url) onCancel?.()
    } catch {
      toast.error("Couldn’t remove this upload.")
    }
  }

  return (
    <section className="grid min-w-0 gap-2.5 border-t pt-4 text-[13px]/5 wrap-anywhere">
      <div className="flex items-start justify-between gap-3">
        <strong className="text-sm font-semibold" title={job.details.title}>
          {job.details.title}
        </strong>
        <span
          className="flex shrink-0 items-center gap-1 font-medium text-muted-foreground tabular-nums"
          role="status"
        >
          <UploadStatus job={job} />
        </span>
      </div>
      {!job.url && (
        <progress
          aria-label="Upload progress"
          className="h-1.5 w-full appearance-none overflow-hidden rounded-full bg-secondary accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-secondary [&::-webkit-progress-value]:bg-primary"
          value={job.percent}
          max={100}
        />
      )}
      {!job.url && job.percent === 100 && !job.active && (
        <p>Resume to confirm the save in your library.</p>
      )}
      {job.error && (
        <p role="alert" className="text-destructive">
          {job.error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 max-sm:[&_button]:h-9">
        {job.url ? (
          <>
            <a
              href={job.url}
              target="_blank"
              rel="noreferrer"
              className="mr-auto inline-flex items-center gap-1 py-1 font-medium underline-offset-4 hover:underline"
            >
              Open saved clip
              <ArrowUpRightIcon className="size-3.5" />
            </a>
            <Button size="sm" variant="ghost" onClick={cancel}>
              Dismiss
            </Button>
          </>
        ) : (
          <AlertDialog>
            <AlertDialogTrigger render={<Button size="sm" variant="ghost" />}>
              Cancel
            </AlertDialogTrigger>
            <AlertDialogContent className="max-h-[90dvh] gap-3 overflow-y-auto p-5 wrap-anywhere sm:p-6">
              <AlertDialogTitle className="text-xl font-semibold tracking-tight">
                Cancel upload?
              </AlertDialogTitle>
              <AlertDialogDescription>
                This removes the recovery copy of{" "}
                <strong className="font-medium text-foreground">
                  {job.details.title}
                </strong>{" "}
                from this browser. It won’t delete a downloaded MP4 or a copy
                already saved in your library.
              </AlertDialogDescription>
              <AlertDialogFooter className="mt-2 max-sm:*:h-10">
                <AlertDialogCancel>Keep upload</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={cancel}>
                  Cancel upload
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        {!job.url &&
          (job.active ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => uploads.pause(job.id)}
            >
              Pause
            </Button>
          ) : (
            <Button size="sm" onClick={() => uploads.resume(job.id)}>
              Resume
            </Button>
          ))}
      </div>
    </section>
  )
}
