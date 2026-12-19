import * as React from "react"
import {
  ArrowSquareOutIcon,
  DownloadSimpleIcon,
  LockIcon,
  ScissorsIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react"
import { buttonVariants } from "@/components/ui/button-variants"
import { Dialog, DialogContent } from "@/components/ui/dialog"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  DeleteButton,
  DeleteClipDialog,
  ViewerHeader,
} from "@/components/viewer-parts"
import { dayLabel, durationOf, formatDuration, type Clip } from "@/lib/api"
import {
  canEditClip,
  clipVisibility,
  editorUrl,
  useClipChange,
  type ClipNav,
} from "@/lib/clip-actions"
import { useClipTime } from "@/lib/clock"
import { isEditableTarget } from "@/lib/keys"

type Props = ClipNav & {
  clip: Clip | null
}

export function ClipViewer(props: Props) {
  const popup = React.useRef<HTMLDivElement>(null)
  /* Keep the last clip while the dialog animates out. */
  const [last, setLast] = React.useState(props.clip)

  if (props.clip && props.clip !== last) setLast(props.clip)

  const clip = props.clip ?? last

  return (
    <Dialog
      open={!!props.clip}
      onOpenChange={(open) => !open && props.onClose()}
    >
      <DialogContent
        ref={popup}
        initialFocus={popup}
        showCloseButton={false}
        finalFocus={() => {
          if (!clip) return true

          const selected = document.querySelector<HTMLButtonElement>(
            `[data-clip-key="${CSS.escape(clip.key)}"]`
          )

          selected?.scrollIntoView({ block: "nearest" })

          return selected ?? true
        }}
        className="flex max-h-[96dvh] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden rounded-xl bg-card p-0 text-card-foreground shadow-2xl sm:max-w-[min(94vw,1280px)]"
      >
        <TooltipProvider delay={300}>
          {clip && (
            <Viewer
              clip={clip}
              nav={props}
              open={!!props.clip}
              key={clip.key}
            />
          )}
        </TooltipProvider>
      </DialogContent>
    </Dialog>
  )
}

function Viewer({
  clip,
  nav,
  open,
}: {
  clip: Clip
  nav: ClipNav
  open: boolean
}) {
  const video = React.useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = React.useState(false)
  const [renaming, setRenaming] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)
  const { mutate, isPending, isError, variables } = useClipChange()
  const clipTime = useClipTime()
  const original = clip.videoId !== null

  const meta = [
    clip.category,
    dayLabel(clip.day),
    clipTime(clip.time, true),
    formatDuration(durationOf(clip)),
  ]

  React.useEffect(() => {
    if (!open || renaming || deleting) return

    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isEditableTarget(e.target) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return

      const player = video.current

      if (e.key === "h" || (e.key === "ArrowUp" && e.target !== player)) {
        if (nav.hasPrev) nav.onNavigate(clip, -1)
      } else if (
        e.key === "l" ||
        (e.key === "ArrowDown" && e.target !== player)
      ) {
        if (nav.hasNext) nav.onNavigate(clip, 1)
      } else if (e.key === "e" && !isPending) setRenaming(true)
      else if ((e.key === "Delete" || e.key === "Backspace") && !isPending)
        setDeleting(true)
      else if (!player || e.target === player) return
      else if (e.key === "ArrowLeft")
        player.currentTime = Math.max(0, player.currentTime - 5)
      else if (e.key === "ArrowRight") player.currentTime += 5
      else if (e.key === "m") player.muted = !player.muted
      else if (e.key === "f") void player.requestFullscreen?.()
      else if (e.key === " " && !(e.target instanceof HTMLButtonElement)) {
        if (player.paused) void player.play()
        else player.pause()
      } else return

      e.preventDefault()
    }

    window.addEventListener("keydown", onKey)

    return () => window.removeEventListener("keydown", onKey)
  }, [open, clip, nav, renaming, deleting, isPending])

  return (
    <>
      <ViewerHeader
        clip={clip}
        nav={nav}
        meta={meta.filter(Boolean).join(" · ")}
        name={
          isError && variables.kind === "rename" ? variables.title : clip.title
        }
        saving={isPending && variables.kind === "rename"}
        renaming={renaming}
        onStartRename={() => setRenaming(true)}
        onRenamed={(name) => {
          setRenaming(false)
          const title = name?.trim()

          if (title && title !== clip.title)
            mutate({ kind: "rename", clip, title })
        }}
      />
      <div className="grid min-h-0 grid-cols-1 overflow-y-auto bg-black lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="relative aspect-video max-h-[max(200px,96dvh-5rem)] min-h-[200px] w-full self-center">
          {original ? (
            <OriginalPlayer clip={clip} open={open} />
          ) : failed ? (
            <p
              role="alert"
              className="absolute inset-0 grid place-items-center px-5 text-center text-sm text-white"
            >
              Can’t play this clip here. Try downloading the MP4.
            </p>
          ) : (
            <video
              ref={video}
              src={clip.url}
              aria-label={clip.title}
              controls
              playsInline
              muted
              autoPlay
              onError={() => setFailed(true)}
              className="absolute inset-0 size-full"
            />
          )}
        </div>
        <div className="flex flex-col gap-3 bg-card p-3 sm:p-4 lg:gap-5 lg:p-5">
          <ClipTools clip={clip} />
          {clip.description && (
            <p className="text-[13px]/5 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {clip.description}
            </p>
          )}
          <div className="mt-auto flex justify-end border-t pt-3">
            <DeleteButton
              original={original}
              disabled={isPending}
              onClick={() => setDeleting(true)}
            />
          </div>
        </div>
      </div>
      <DeleteClipDialog
        clip={deleting ? clip : null}
        onClose={() => setDeleting(false)}
        onConfirm={() =>
          mutate(
            { kind: "delete", clip },
            {
              onSuccess: () => {
                if (nav.hasNext) nav.onNavigate(clip, 1)
                else if (nav.hasPrev) nav.onNavigate(clip, -1)
                else nav.onClose()
              },
            }
          )
        }
      />
    </>
  )
}

function OriginalPlayer({ clip, open }: { clip: Clip; open: boolean }) {
  if (!clip.videoId || !canEditClip(clip)) {
    const reason =
      clip.privacy === "private"
        ? "This video is private on YouTube."
        : clip.madeForKids === true
          ? "This video is marked as made for kids."
          : "The audience or visibility of this video is unknown."

    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-5 text-center text-white">
        <p className="text-sm text-balance">{reason}</p>
        <a
          href={clip.url}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: "secondary" })}
        >
          Watch on YouTube <ArrowSquareOutIcon />
        </a>
      </div>
    )
  }

  if (!open) return null

  return (
    <iframe
      src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(clip.videoId)}?playsinline=1&rel=0`}
      title={clip.title}
      allow="encrypted-media; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      className="absolute inset-0 size-full border-0"
    />
  )
}

function visibilityHint(clip: Clip) {
  if (clip.videoId === null)
    return "Only you can watch this copy in Better Clips."

  if (clip.privacy === "unlisted")
    return "Anyone with the link can watch. Check YouTube Studio before sharing."

  if (clip.privacy === "public") return "Anyone can find and watch this video."

  if (clip.privacy === "private")
    return "Sign in to YouTube with an account that has access."

  return "Check who can watch on YouTube."
}

function ClipTools({ clip }: { clip: Clip }) {
  const original = clip.videoId !== null
  const editable = canEditClip(clip)

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 lg:flex-col lg:items-start">
        <p className="flex items-center gap-1.5 text-sm font-semibold">
          {original ? (
            <YoutubeLogoIcon className="size-4" />
          ) : (
            <LockIcon className="size-4" />
          )}
          {clipVisibility(clip)}
          {original && " on YouTube"}
        </p>
        <p className="text-[13px]/5 text-muted-foreground">
          {visibilityHint(clip)}
        </p>
      </div>
      {editable && (
        <div className="flex flex-wrap gap-2 lg:flex-col">
          <a
            href={editorUrl(clip)}
            className={buttonVariants({
              className: "max-sm:flex-1 max-sm:px-2",
            })}
          >
            <ScissorsIcon /> Edit in FilmCraft
          </a>
          {original ? (
            <a
              href={clip.url}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({
                variant: "outline",
                className: "max-sm:flex-1 max-sm:px-2",
              })}
            >
              Watch on YouTube <ArrowSquareOutIcon />
            </a>
          ) : (
            <a
              href={clip.url}
              download={`${clip.title}.mp4`}
              className={buttonVariants({
                variant: "outline",
                className: "max-sm:flex-1 max-sm:px-2",
              })}
            >
              <DownloadSimpleIcon /> Download
            </a>
          )}
          {original && (
            <p className="basis-full text-[13px]/5 text-muted-foreground lg:basis-auto">
              {clip.canImport
                ? "Save a private copy without changing the YouTube video."
                : "Choose your local MP4 in FilmCraft to edit a copy."}
            </p>
          )}
        </div>
      )}
    </>
  )
}
