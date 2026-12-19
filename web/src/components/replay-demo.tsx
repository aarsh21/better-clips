import * as React from "react"
import {
  ArrowCounterClockwiseIcon,
  ArrowRightIcon,
  CheckCircleIcon,
  DownloadSimpleIcon,
  FilmStripIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SquaresFourIcon,
} from "@phosphor-icons/react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from "@/components/ui/dialog"
import { APP_PATH } from "@/lib/view"
import { loadSample, sampleName, sampleUrl } from "@/lib/sample"

const sample = {
  img: "coast",
  title: "Sunset sprint",
  game: "Coast Run",
  length: "0:30",
  category: "Racing",
}

function useSamplePlayer(
  player: React.RefObject<HTMLVideoElement | null>,
  requested: boolean
) {
  const [failed, setFailed] = React.useState(false)

  const { data, isError, isLoading } = useQuery({
    queryKey: ["sample", sampleUrl],
    queryFn: loadSample,
    enabled: requested,
    staleTime: Infinity,
  })

  React.useEffect(() => {
    if (!data || !player.current) return

    const url = URL.createObjectURL(data)
    player.current.setAttribute("src", url)

    return () => URL.revokeObjectURL(url)
  }, [player, data])

  return { failed: failed || isError, setFailed, isLoading }
}

export function ReplayDemo({
  saved,
  onSave,
}: {
  saved: boolean
  onSave: (saved: boolean) => void
}) {
  const [requested, setRequested] = React.useState(false)
  const [playing, setPlaying] = React.useState(false)
  const [position, setPosition] = React.useState(0)
  const player = React.useRef<HTMLVideoElement>(null)
  const { failed, setFailed, isLoading } = useSamplePlayer(player, requested)

  function play(video: HTMLVideoElement) {
    void video.play().catch((error: DOMException) => {
      if (error.name !== "AbortError") setFailed(true)
    })
  }

  function toggle() {
    const video = player.current

    if (!video) return

    setRequested(true)
    setPlaying(!playing)

    if (playing) video.pause()
    else if (video.readyState) play(video)
  }

  function seek(time: number) {
    setRequested(true)
    setPosition(time)

    if (player.current?.readyState) player.current.currentTime = time
  }

  function save() {
    player.current?.pause()
    setPlaying(false)

    if (saved && requested) seek(0)

    onSave(!saved)
  }

  return (
    <figure
      aria-label="Replay demo"
      className="overflow-hidden rounded-2xl border bg-card shadow-lg shadow-black/5"
    >
      <div className="relative aspect-video overflow-hidden bg-black text-white sm:aspect-[2.55] lg:aspect-[2.95]">
        <video
          ref={player}
          playsInline
          muted
          poster="/home/coast.webp"
          aria-label="Silent racing demo. A blue car overtakes three rivals on a coastal road at sunset."
          className="size-full object-cover object-[50%_56%]"
          onLoadedMetadata={({ currentTarget }) => {
            currentTarget.currentTime = position

            if (playing) play(currentTarget)
          }}
          onPause={() => setPlaying(false)}
          onError={() => setFailed(true)}
          onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 bg-linear-to-b from-black/55 to-transparent px-4 pt-3 pb-8 text-sm font-medium sm:px-6 sm:pt-5">
          <span className="size-2 rounded-full bg-[#82f5ce]" />{" "}
          {isLoading ? "Loading replay…" : "Replay demo"}
        </div>
        {saved && (
          <div className="absolute inset-0 grid place-items-center bg-black/40">
            <a
              href="#library"
              className="flex items-center gap-3 rounded-xl border border-white/15 bg-black/80 px-4 py-3 text-sm shadow-lg backdrop-blur-md motion-safe:animate-[clip-land_260ms_ease-out]"
            >
              <CheckCircleIcon
                className="size-7 text-[#82f5ce]"
                weight="fill"
              />
              <span>
                View in sample library
                <span className="block text-xs text-white/70">
                  Nothing was uploaded.
                </span>
              </span>
              <ArrowRightIcon />
            </a>
          </div>
        )}
      </div>
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-4 px-3 py-4 sm:gap-x-5 sm:px-5 sm:py-5">
        {failed ? (
          <p role="status" className="mr-auto text-sm">
            Can’t play the demo.{" "}
            <a href={sampleUrl} download className="underline">
              Download the MP4
            </a>
          </p>
        ) : (
          <>
            <Button
              variant="secondary"
              size="icon"
              aria-label={playing ? "Pause replay" : "Play replay"}
              onClick={toggle}
              className="size-10 rounded-full"
              disabled={saved}
            >
              {playing ? (
                <PauseIcon weight="fill" />
              ) : (
                <PlayIcon weight="fill" />
              )}
            </Button>
            <span className="mr-auto font-mono text-[11px] tabular-nums sm:text-xs">
              0:{String(Math.floor(position)).padStart(2, "0")}{" "}
              <span className="text-muted-foreground max-[350px]:hidden">
                / 0:30
              </span>
            </span>
            <div className="relative h-10 min-w-0 rounded-md bg-black has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 max-md:order-first max-md:w-full md:flex-1">
              <picture>
                <source
                  media="(max-width: 1000px)"
                  srcSet="/home/coast-mobile.webp"
                />
                <img
                  src="/home/coast-track.webp"
                  alt=""
                  className="size-full rounded-md opacity-75"
                />
              </picture>
              <div
                className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-[#82f5ce] shadow-md before:absolute before:-left-1 before:h-1.5 before:w-2.5 before:rounded-sm before:bg-inherit"
                style={{ left: `${(position / 30) * 100}%` }}
              />
              <input
                aria-label="Seek replay"
                aria-valuetext={`${Math.floor(position)} seconds of 30`}
                type="range"
                min="0"
                max="30"
                step="0.1"
                value={position}
                disabled={saved}
                onChange={(e) => seek(e.target.valueAsNumber)}
                className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
              />
            </div>
          </>
        )}
        <Button
          variant="outline"
          onClick={save}
          className="h-10 gap-2 max-sm:px-2 sm:text-sm"
        >
          {saved ? (
            <>
              <ArrowCounterClockwiseIcon /> Try again
            </>
          ) : (
            <>
              <FilmStripIcon className="max-[350px]:hidden" /> Try saving a clip
            </>
          )}
        </Button>
        <span className="sr-only" role="status">
          {saved
            ? "Sunset sprint saved in the sample library. Nothing was uploaded."
            : ""}
        </span>
      </figcaption>
    </figure>
  )
}

const clips = [
  {
    img: "arena",
    title: "Clutch 1v3",
    game: "Neon Bastion",
    length: "0:30",
    category: "Shooters",
  },
  {
    img: "race",
    title: "Last-lap pass",
    game: "Overdrive 99",
    length: "0:20",
    category: "Racing",
  },
  {
    img: "boss",
    title: "Hollow Choir, no hit",
    game: "Ashen Vigil",
    length: "0:45",
    category: "Adventure",
  },
  {
    img: "alley",
    title: "Ace on B site",
    game: "Sandline",
    length: "0:30",
    category: "Shooters",
  },
  {
    img: "royale",
    title: "Final circle",
    game: "Dropzone",
    length: "0:25",
    category: "Shooters",
  },
  {
    img: "stream",
    title: "Drift line on stream",
    game: "Night Circuit",
    length: "0:40",
    category: "Racing",
  },
]

function SavedReplay() {
  const player = React.useRef<HTMLVideoElement>(null)
  const { failed, setFailed } = useSamplePlayer(player, true)

  return failed ? (
    <p role="status">Can’t play the demo. Download the MP4 to watch it.</p>
  ) : (
    <video
      ref={player}
      poster="/home/coast.webp"
      playsInline
      controls
      muted
      onError={() => setFailed(true)}
      className="aspect-video w-full rounded-lg"
      aria-label="Silent racing demo"
    />
  )
}

function SampleClip({ clip }: { clip: typeof sample }) {
  const src = `/home/${clip.img}.webp`

  return (
    <Dialog>
      <DialogTrigger className="group min-w-0 rounded-lg text-left">
        <span className="relative block aspect-video overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10">
          <img
            loading="lazy"
            src={src}
            alt=""
            className="size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out motion-safe:group-hover:scale-[1.035]"
          />
          {clip === sample && (
            <span className="absolute top-2 left-2 rounded bg-black/75 px-1.5 text-xs/6 text-white">
              Just saved
            </span>
          )}
          <span className="absolute right-2 bottom-2 rounded bg-black/75 px-1.5 text-xs/5 text-white tabular-nums">
            {clip.length}
          </span>
        </span>
        <span className="mt-2 block truncate text-sm font-semibold sm:text-base">
          {clip.title}
        </span>
        <span className="block truncate text-xs text-muted-foreground sm:text-sm">
          {clip.game} · {clip.category}
        </span>
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-auto sm:max-w-3xl">
        <DialogTitle>{clip.title}</DialogTitle>
        {clip === sample ? (
          <SavedReplay />
        ) : (
          <img src={src} alt={clip.game} className="w-full rounded-lg" />
        )}
        <DialogDescription>
          {clip === sample ? "Sample replay" : "Sample frame"} · {clip.game} ·{" "}
          {clip.length}
        </DialogDescription>
        {clip === sample && (
          <a
            href={sampleUrl}
            download={sampleName}
            className={buttonVariants()}
          >
            <DownloadSimpleIcon /> Download sample MP4
          </a>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function SampleLibrary({ saved }: { saved: boolean }) {
  const [filter, setFilter] = React.useState("")
  const [query, setQuery] = React.useState("")
  const [compact, setCompact] = React.useState(false)
  const all = saved ? [sample, ...clips] : clips

  const visible = all.filter(
    (clip) =>
      (!filter || clip.category === filter) &&
      `${clip.title} ${clip.game}`
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  )

  return (
    <section id="library" className="min-w-0 scroll-mt-10">
      <h2 className="font-display text-4xl sm:text-5xl">
        Explore the sample library
      </h2>
      <p className="mt-3 text-lg text-pretty text-muted-foreground">
        Search these examples by game or title. Your dashboard lists YouTube
        uploads from OBS alongside your private edits.
      </p>
      <div className="my-6 flex flex-wrap items-center gap-2">
        <label className="flex h-10 items-center gap-2 rounded-lg border bg-card px-3 text-muted-foreground focus-within:ring-1 focus-within:ring-ring max-sm:w-full">
          <MagnifyingGlassIcon className="size-4 shrink-0" />
          <input
            aria-label="Search sample clips"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search clips"
            className="min-w-0 flex-1 text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
          />
        </label>
        <select
          aria-label="Filter clips by category"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-10 min-w-0 rounded-lg border bg-card px-2 text-sm font-medium"
        >
          <option value="">All clips</option>
          {["Shooters", "Racing", "Adventure"].map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <Button
          aria-label="Compact grid"
          aria-pressed={compact}
          variant={compact ? "secondary" : "ghost"}
          size="icon"
          onClick={() => setCompact(!compact)}
        >
          <SquaresFourIcon />
        </Button>
        <a
          href={`${APP_PATH}?edit=new`}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "ml-auto h-10 max-sm:px-2"
          )}
        >
          <PlusIcon /> New edit
        </a>
      </div>
      <div
        className={cn(
          "grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:gap-x-6 lg:gap-y-8",
          compact && "gap-2 sm:grid-cols-4 lg:gap-3"
        )}
      >
        {visible.map((clip) => (
          <SampleClip key={clip.img} clip={clip} />
        ))}
      </div>
      {!visible.length && (
        <p role="status" className="py-12 text-center text-muted-foreground">
          No matching clips.{" "}
          <button
            type="button"
            onClick={() => {
              setFilter("")
              setQuery("")
            }}
            className="text-foreground underline underline-offset-4"
          >
            Clear filters
          </button>
        </p>
      )}
    </section>
  )
}
