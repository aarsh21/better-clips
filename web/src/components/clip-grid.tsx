import * as React from "react"
import {
  ArrowSquareOutIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FilmStripIcon,
  LockIcon,
  PlayIcon,
  ScissorsIcon,
  TrashIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react"
import { cn } from "cn"
import { DeleteClipDialog } from "@/components/viewer-parts"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { dayLabel, durationOf, formatDuration, type Clip } from "@/lib/api"
import {
  canEditClip,
  clipVisibility,
  editorUrl,
  useClipChange,
} from "@/lib/clip-actions"
import { useClipTime } from "@/lib/clock"

export function ClipGrid({
  clips,
  byDay,
  onOpen,
  list,
  toolbar,
}: {
  clips: Clip[]
  byDay: boolean
  onOpen: (clip: Clip) => void
  list: boolean
  toolbar: React.ReactNode
}) {
  const days = React.useMemo(() => {
    const groups = new Map<string, Clip[]>()

    for (const clip of clips) {
      const key = byDay ? clip.day : ""
      const group = groups.get(key) ?? []
      group.push(clip)
      groups.set(key, group)
    }

    return [...groups]
  }, [clips, byDay])

  const { mutate } = useClipChange()
  const [deleting, setDeleting] = React.useState<Clip | null>(null)

  return (
    <div className="flex flex-col gap-8 sm:gap-9">
      {days.map(([day, group], index) => (
        <section key={day || "all"}>
          <div className="mb-3 flex items-center gap-2 sm:mb-4">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {day && (
                <h2 className="text-base font-semibold">{dayLabel(day)}</h2>
              )}
              <span className="text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
                {group.length} {group.length === 1 ? "clip" : "clips"}
              </span>
            </div>
            {index === 0 && toolbar}
          </div>
          <div
            className={
              list
                ? "divide-y border-t"
                : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-x-4 gap-y-7 xl:gap-x-5"
            }
          >
            {group.map((clip) => (
              <ClipCard
                key={clip.key}
                clip={clip}
                byDay={byDay}
                list={list}
                onOpen={() => onOpen(clip)}
                onDelete={() => setDeleting(clip)}
              />
            ))}
          </div>
        </section>
      ))}
      <DeleteClipDialog
        clip={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={(clip) => mutate({ clip, kind: "delete" })}
      />
    </div>
  )
}

function ClipCard({
  clip,
  byDay,
  list,
  onOpen,
  onDelete,
}: {
  clip: Clip
  byDay: boolean
  list: boolean
  onOpen: () => void
  onDelete: () => void
}) {
  const clipTime = useClipTime()
  const original = clip.videoId !== null
  const Source = original ? YoutubeLogoIcon : LockIcon
  const label = clipVisibility(clip)
  const source = original ? `${label} on YouTube` : "Private in Better Clips"
  const title = clip.title

  const date = byDay
    ? clipTime(clip.time)
    : `${dayLabel(clip.day)} ${clipTime(clip.time)}`

  return (
    <div
      className={cn("relative min-w-0", list && "flex items-center gap-2 py-3")}
    >
      <button
        data-clip-key={clip.key}
        onClick={onOpen}
        className={cn(
          "group flex min-w-0 scroll-mt-24 rounded-lg text-left outline-none",
          list
            ? "flex-1 items-center gap-3 sm:gap-5"
            : "w-full flex-col gap-2.5"
        )}
      >
        <ClipThumbnail clip={clip} list={list} />
        <span className="sr-only">{source} </span>
        <span
          className={cn(
            "flex min-w-0 flex-col gap-1",
            list ? "flex-1" : "w-full"
          )}
        >
          <span className="truncate text-[15px]/5 font-semibold" title={title}>
            {title}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[13px]/5 text-muted-foreground">
            <span
              aria-hidden
              title={source}
              className={cn(
                "flex shrink-0 items-center gap-1",
                list && "sm:hidden"
              )}
            >
              <Source className="size-3.5" />
              {label}
            </span>
            <span className="truncate tabular-nums" title={date}>
              <span aria-hidden className={list ? "sm:hidden" : undefined}>
                ·{" "}
              </span>
              {date}
              {clip.category && ` · ${clip.category}`}
            </span>
          </span>
        </span>
        {list && (
          <span
            aria-hidden
            title={source}
            className="hidden w-36 items-center gap-2 text-[13px] text-muted-foreground sm:flex"
          >
            <Source className="size-4 shrink-0" aria-hidden />
            {label}
          </span>
        )}
      </button>
      <ClipActions clip={clip} list={list} onDelete={onDelete} />
    </div>
  )
}

function ClipActions({
  clip,
  list,
  onDelete,
}: {
  clip: Clip
  list: boolean
  onDelete: () => void
}) {
  const original = clip.videoId !== null
  const editable = canEditClip(clip)
  const label = editable ? "Edit in FilmCraft" : "Watch on YouTube"

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-1",
        !list && "mt-1 -mr-1 -ml-2"
      )}
    >
      <a
        href={editable ? editorUrl(clip) : clip.url}
        target={editable ? undefined : "_blank"}
        rel={editable ? undefined : "noreferrer"}
        aria-label={label}
        title={`${label}: ${clip.title}`}
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "px-2 text-primary hover:bg-primary/10 hover:text-primary",
          list && "max-sm:size-9 max-sm:p-0"
        )}
      >
        {editable ? <ScissorsIcon /> : <ArrowSquareOutIcon />}
        <span className={list ? "max-sm:sr-only" : undefined}>{label}</span>
      </a>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${clip.title}`}
              className="text-muted-foreground"
            />
          }
        >
          <DotsThreeIcon className="size-5" weight="bold" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {original ? (
            <DropdownMenuItem
              render={
                <a href={clip.url} target="_blank" rel="noreferrer">
                  <ArrowSquareOutIcon /> Watch on YouTube
                </a>
              }
            />
          ) : (
            <DropdownMenuItem
              render={
                <a href={clip.url} download={`${clip.title}.mp4`}>
                  <DownloadSimpleIcon /> Download
                </a>
              }
            />
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <TrashIcon />{" "}
            {original ? "Remove from library" : "Delete from Better Clips"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function ClipThumbnail({ clip, list }: { clip: Clip; list: boolean }) {
  const duration = formatDuration(durationOf(clip))
  const { videoId } = clip
  const frame = React.useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = React.useState(false)

  /* Keep video decoders and range requests limited to the visible rows. */
  React.useEffect(() => {
    if (videoId !== null || !frame.current) return

    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting)
    )

    observer.observe(frame.current)

    return () => observer.disconnect()
  }, [videoId])

  return (
    <span
      ref={frame}
      aria-hidden
      className={cn(
        "relative isolate grid aspect-video shrink-0 place-items-center overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/5 transition-shadow group-hover:ring-foreground/25 group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background",
        list ? "w-24 sm:w-32" : "w-full"
      )}
    >
      {videoId !== null ? (
        <>
          <YoutubeLogoIcon
            weight="fill"
            className="size-8 text-muted-foreground"
          />
          {canEditClip(clip) && (
            <img
              src={`https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`}
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={(event) => {
                event.currentTarget.hidden = true
              }}
              className="absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:scale-[1.02]"
            />
          )}
        </>
      ) : (
        <>
          <FilmStripIcon className="absolute size-6 text-muted-foreground/60" />
          {visible && (
            <video
              src={`${clip.url}#t=0.1`}
              muted
              playsInline
              preload="metadata"
              onError={(event) => {
                event.currentTarget.hidden = true
              }}
              className="pointer-events-none absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:scale-[1.02]"
            />
          )}
        </>
      )}
      {canEditClip(clip) && (
        <span className="absolute grid size-10 place-items-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <PlayIcon weight="fill" className="ml-0.5" />
        </span>
      )}
      {duration && (
        <span
          className={cn(
            "absolute right-2 bottom-2 rounded-sm bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums",
            list && "right-1 bottom-1 text-[11px]"
          )}
        >
          {duration}
        </span>
      )}
    </span>
  )
}
