import * as React from "react"
import {
  DeviceMobileIcon,
  FilmStripIcon,
  PauseIcon,
  PlayIcon,
  RectangleIcon,
  ScissorsIcon,
  SpeakerHighIcon,
  TextTIcon,
} from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ExportLabel, PublishCut } from "@/components/publish-cut"
import { hasQuickEdit } from "@/lib/edit-upload"
import type { QuickEdit } from "@/lib/filmcraft"

export function QuickEditor({
  file,
  imported,
  edit,
  change,
  open,
}: {
  file: File
  imported: boolean
  edit: QuickEdit
  change: (edit: QuickEdit) => void
  open: (render: boolean) => void
}) {
  const video = React.useRef<HTMLVideoElement>(null)
  const exportButton = React.useRef<HTMLButtonElement>(null)
  const [duration, setDuration] = React.useState(0)
  const [aspect, setAspect] = React.useState(16 / 9)
  const [playing, setPlaying] = React.useState(false)
  const [time, setTime] = React.useState(0)
  const [failed, setFailed] = React.useState(false)
  const [review, setReview] = React.useState(false)
  const [preview, setPreview] = React.useState("")
  const { start, vertical, text, volume } = edit
  const end = edit.end || duration
  const original = !hasQuickEdit(edit, duration)
  const ratio = vertical ? 9 / 16 : aspect

  React.useEffect(() => {
    const url = URL.createObjectURL(file)
    video.current!.src = url

    return () => URL.revokeObjectURL(url)
  }, [file])

  function seek(value: number) {
    const player = video.current!
    player.pause()
    player.currentTime = value
    setTime(value)
  }

  return (
    <section className="mx-auto my-auto grid w-full max-w-[96rem] grid-cols-1 gap-4 p-3 text-sm sm:p-5 md:grid-cols-[minmax(0,1fr)_18rem] lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-6 lg:p-6 max-md:[&_:is(input,button)]:scroll-mt-[min(36dvh,60vw)]">
      <div className="contents md:flex md:min-w-0 md:flex-col">
        <div className="[container-type:inline-size] sticky top-0 z-10 grid h-[min(34dvh,56vw)] place-items-center overflow-hidden rounded-t-xl bg-black md:static md:h-[clamp(18rem,100dvh-20rem,46rem)] md:grow">
          <div
            className="[container-type:size] relative max-w-full overflow-hidden"
            style={{
              aspectRatio: ratio,
              height: `min(100%, ${100 / ratio}cqw)`,
            }}
          >
            {/* A local source has no separate captions file. Timed captions are authored in FilmCraft. */}
            {/* react-doctor-disable-next-line react-doctor/media-has-caption */}
            <video
              ref={video}
              playsInline
              aria-label="Cut preview"
              className="absolute inset-0 size-full object-cover"
              onLoadedMetadata={({ currentTarget: p }) => {
                if (!Number.isFinite(p.duration) || !p.videoWidth) {
                  setFailed(true)

                  return
                }

                setDuration(p.duration)
                setAspect(p.videoWidth / p.videoHeight)
                p.volume = volume / 100
                p.currentTime = start
              }}
              onError={() => setFailed(true)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={({ currentTarget: p }) => {
                if (!p.paused && p.currentTime >= end) {
                  p.pause()
                  p.currentTime = end
                }

                setTime(p.currentTime)
              }}
            />
            <span
              className="absolute top-[74%] left-[6%] w-[88%] leading-tight wrap-anywhere text-white"
              style={{ fontSize: "min(7.5cqw,6.5cqh)" }}
            >
              {text}
            </span>
          </div>
        </div>
        <div className="-mt-4 rounded-b-xl border border-t-0 bg-card p-4 sm:px-5 md:mt-0">
          {failed ? (
            <p role="alert">
              This browser can’t preview the file. Try opening it in FilmCraft.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <Button
                  variant="secondary"
                  size="icon-sm"
                  aria-label={playing ? "Pause" : "Play selection"}
                  title={playing ? "Pause" : "Play selection"}
                  disabled={!duration}
                  onClick={() => {
                    const p = video.current!

                    if (playing) {
                      p.pause()

                      return
                    }

                    if (p.currentTime < start || p.currentTime >= end)
                      p.currentTime = start
                    void p.play().catch(() => setFailed(true))
                  }}
                >
                  {playing ? <PauseIcon /> : <PlayIcon weight="fill" />}
                </Button>
                <span className="font-mono text-xs tabular-nums">
                  {time.toFixed(2)}{" "}
                  <span className="text-muted-foreground">
                    / {duration.toFixed(2)} s
                  </span>
                </span>
                <span className="ml-auto flex items-center gap-1.5 text-xs font-medium text-primary tabular-nums">
                  <ScissorsIcon className="size-4" /> {(end - start).toFixed(2)}{" "}
                  s selected
                </span>
              </div>
              <TrimTrack
                start={start}
                end={end}
                duration={duration}
                time={time}
                seek={seek}
                trim={(edge, value) => {
                  change({
                    ...edit,
                    [edge]: edge === "end" && value === duration ? 0 : value,
                  })
                  seek(value)
                }}
              />
            </>
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-col rounded-xl border bg-card text-[13px]">
        <h1 className="border-b px-5 py-4 text-base font-semibold tracking-tight">
          Quick edit
        </h1>
        <div className="space-y-5 p-5">
          <fieldset className="min-w-0">
            <legend className="mb-2 font-medium">Video format</legend>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {["Original", "Shorts · 9:16"].map((name, i) => (
                <Button
                  key={name}
                  size="sm"
                  variant="ghost"
                  aria-pressed={vertical === !!i}
                  className="min-w-0 gap-1 px-1 text-muted-foreground aria-pressed:bg-popover aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:ring-1 aria-pressed:ring-foreground/10"
                  onClick={() => change({ ...edit, vertical: !!i })}
                >
                  {i ? <DeviceMobileIcon /> : <RectangleIcon />}
                  {name}
                </Button>
              ))}
            </div>
            <p className="mt-2 text-xs/5 text-muted-foreground">
              A Short keeps the center of the frame.
            </p>
          </fieldset>
          <label className="block">
            <span className="flex items-center gap-2 font-medium">
              <SpeakerHighIcon className="size-4 text-muted-foreground" />
              Volume <span className="ml-auto tabular-nums">{volume}%</span>
            </span>
            <input
              type="range"
              aria-label="Volume"
              aria-valuetext={`${volume}%`}
              value={volume}
              min={0}
              max={100}
              className="mt-2 block h-5 w-full cursor-pointer accent-primary"
              onChange={(e) => {
                video.current!.volume = e.target.valueAsNumber / 100
                change({ ...edit, volume: e.target.valueAsNumber })
              }}
            />
          </label>
          <label className="block">
            <span className="flex items-center gap-2 font-medium">
              <TextTIcon className="size-4 text-muted-foreground" />
              Text overlay
            </span>
            <Input
              className="mt-2"
              value={text}
              maxLength={48}
              placeholder="Add a line to the video"
              onChange={(e) => change({ ...edit, text: e.target.value })}
            />
          </label>
        </div>
        <div className="mt-auto space-y-2 border-t p-5">
          <p className="mb-3 text-[13px]/5 text-muted-foreground">
            {original
              ? imported
                ? "Make an edit to export a new cut, or preview the original MP4."
                : "Save the original to your device, or make an edit to export a new cut."
              : "Review your cut before saving. Your original stays unchanged."}
          </p>
          <Button
            ref={exportButton}
            className="w-full"
            disabled={!duration || failed}
            onClick={() => {
              if (!original) return open(true)
              const player = video.current!
              player.pause()
              setPreview(player.src)
              setReview(true)
            }}
          >
            <ExportLabel original={original} />
          </Button>
          <Button
            className="w-full"
            variant="outline"
            onClick={() => open(false)}
          >
            <FilmStripIcon />
            Open full FilmCraft
          </Button>
        </div>
      </div>
      {preview && (
        <PublishCut
          file={file}
          preview={preview}
          edited={false}
          clip={null}
          returnFocus={exportButton}
          open={review}
          onOpenChange={setReview}
        />
      )}
    </section>
  )
}

function TrimTrack({
  start,
  end,
  time,
  duration,
  seek,
  trim,
}: {
  start: number
  end: number
  time: number
  duration: number
  seek: (value: number) => void
  trim: (edge: "start" | "end", value: number) => void
}) {
  const gap = Math.min(duration, 0.1)

  const position = (value: number) =>
    `${duration ? (value / duration) * 100 : 0}%`

  return (
    <fieldset className="min-w-0" disabled={!duration}>
      <legend className="sr-only">Trim</legend>
      <div className="relative mx-6 mt-4 mb-3 h-11 bg-muted">
        <div
          className="absolute inset-y-0 border-y-2 border-primary bg-primary/15"
          style={{ left: position(start), right: position(duration - end) }}
        />
        <div className="absolute inset-x-0 top-2 h-2 bg-[repeating-linear-gradient(to_right,currentColor_0_1px,transparent_1px_2.5%)] text-foreground/25" />
        <div className="absolute inset-x-0 bottom-2 h-2 bg-[repeating-linear-gradient(to_right,currentColor_0_1px,transparent_1px_10%)] text-foreground/40" />
        <input
          type="range"
          aria-label="Preview position"
          aria-valuetext={`${time.toFixed(2)} seconds`}
          className="absolute inset-0 size-full cursor-crosshair appearance-none bg-transparent [&::-moz-range-thumb]:w-0.5 [&::-moz-range-thumb]:opacity-0 [&::-webkit-slider-thumb]:w-0.5 [&::-webkit-slider-thumb]:appearance-none"
          min={0}
          max={duration}
          step="0.01"
          value={time}
          onChange={(e) => seek(e.target.valueAsNumber)}
        />
        <div
          className="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground before:absolute before:-left-[3px] before:size-2 before:rounded-sm before:bg-foreground"
          style={{ left: position(time) }}
        />
        {/* Native thumbs sit outside the selection so both stay reachable even on short cuts. */}
        {(["Start", "End"] as const).map((label) => {
          const first = label === "Start"
          const value = first ? start : end

          return (
            <div
              key={label}
              className={`pointer-events-none absolute inset-y-0 ${first ? "right-0 -left-6" : "-right-6 left-0"}`}
            >
              <input
                className="peer absolute inset-0 size-full touch-none appearance-none opacity-0 [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-11 [&::-moz-range-thumb]:w-6 [&::-moz-range-thumb]:cursor-ew-resize [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-11 [&::-webkit-slider-thumb]:w-6 [&::-webkit-slider-thumb]:cursor-ew-resize [&::-webkit-slider-thumb]:appearance-none"
                type="range"
                aria-label={label}
                aria-valuetext={`${value.toFixed(2)} seconds`}
                min={0}
                max={duration}
                step="0.01"
                value={value}
                onChange={(e) => {
                  const next = e.target.valueAsNumber

                  if (first) trim("start", Math.min(next, end - gap))
                  else trim("end", Math.max(next, start + gap))
                }}
              />
              <div
                className={`absolute inset-y-0 grid w-6 place-items-center bg-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-foreground ${first ? "rounded-l-md" : "rounded-r-md"}`}
                style={{
                  left: position(value),
                  transform: `translateX(-${position(value)})`,
                }}
              >
                <span className="h-4 w-1.5 border-x-2 border-primary-foreground" />
              </div>
            </div>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
        <Button
          variant="outline"
          size="sm"
          className="px-2 text-xs disabled:opacity-80"
          title="Start the clip at the current frame"
          disabled={time > end - gap}
          onClick={() => trim("start", time)}
        >
          Set start{" "}
          <span className="font-mono text-muted-foreground">
            {start.toFixed(2)} s
          </span>
        </Button>
        <p className="order-last w-full text-center text-muted-foreground lg:order-none lg:w-auto">
          Drag the handles to trim.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="px-2 text-xs disabled:opacity-80"
          title="End the clip at the current frame"
          disabled={time < start + gap}
          onClick={() => trim("end", time)}
        >
          Set end{" "}
          <span className="font-mono text-muted-foreground">
            {end.toFixed(2)} s
          </span>
        </Button>
      </div>
    </fieldset>
  )
}
