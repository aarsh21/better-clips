import * as React from "react"
import { SpinnerGapIcon, VideoIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { openSource, type Clip } from "@/lib/api"
import { fingerprint, type Draft } from "@/lib/filmcraft"

async function download(
  clip: Clip,
  signal: AbortSignal,
  progress: (percent: number) => void
) {
  const response = await openSource(clip, signal)
  const size = Number(response.headers.get("Content-Length"))

  if (
    !response.body ||
    !/^video\/mp4(?:;|$)/i.test(response.headers.get("Content-Type") ?? "") ||
    !Number.isSafeInteger(size) ||
    size < 12 ||
    size > 512 * 1024 * 1024
  )
    throw new Error("Couldn’t get an MP4 up to 512 MiB.")

  let received = 0
  const incomplete = "The download was incomplete. Try again."

  // Let the browser build a Blob rather than retaining every chunk in JS.
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength

      if (received > size) throw new Error(incomplete)
      progress(Math.floor((100 * received) / size))
      controller.enqueue(chunk)
    },
  })

  const blob = await new Response(
    response.body.pipeThrough(meter, { signal })
  ).blob()

  if (blob.size !== size) throw new Error(incomplete)

  if ((await blob.slice(4, 8).text()) !== "ftyp")
    throw new Error("Invalid MP4. Choose a local copy.")

  return new File([blob], `clip-${clip.videoId ?? clip.id}.mp4`, {
    type: "video/mp4",
  })
}

export function ImportButton({
  error,
  disabled,
  onClick,
}: {
  error?: string
  disabled: boolean
  onClick: () => void
}) {
  return (
    <div className="space-y-3 text-center">
      {error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {error}
        </p>
      )}
      <Button size="lg" disabled={disabled} onClick={onClick}>
        <VideoIcon />
        {error ? "Retry import" : "Reopen clip"}
      </Button>
    </div>
  )
}

export function SourceDownload({
  clip,
  recover,
  open,
  fallback,
}: {
  clip: Clip
  recover: Draft | null
  open: (file: File, hash: string, draft: Draft | null) => void
  fallback: (message?: string) => void
}) {
  const [percent, setPercent] = React.useState<number>()
  const [mismatch, setMismatch] = React.useState<{ file: File; hash: string }>()
  const request = React.useRef<AbortController | null>(null)

  const ready = React.useEffectEvent((file: File, hash: string) => {
    if (recover && hash !== recover.fingerprint) setMismatch({ file, hash })
    else open(file, hash, recover)
  })

  const failed = React.useEffectEvent(fallback)

  const load = React.useEffectEvent((signal: AbortSignal) =>
    download(clip, signal, setPercent)
  )

  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller

    // Strict Mode cleans up the first mount before this microtask runs.
    queueMicrotask(async () => {
      if (signal.aborted) return

      try {
        const file = await load(signal)
        const hash = await fingerprint(file, signal)

        if (!signal.aborted) ready(file, hash)
      } catch (error) {
        if (!signal.aborted)
          failed(
            error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : "Couldn’t open the video. Check your connection or choose an MP4."
          )
      }
    })

    return () => controller.abort()
  }, [clip.id])

  return (
    <section className="mx-auto my-auto w-full max-w-lg space-y-6 px-5 py-10 text-center text-sm">
      <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl">
        {clip.title}
      </h1>
      {mismatch && recover ? (
        <div className="space-y-4 rounded-2xl border bg-card p-6">
          <p role="alert" className="leading-relaxed wrap-anywhere">
            This copy doesn’t match <strong>{recover.name}</strong>. Your draft
            is unchanged. Relink the original MP4 to resume, or replace your
            draft with a new edit of this copy.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => fallback()}>Keep draft</Button>
            <Button
              variant="outline"
              onClick={() => open(mismatch.file, mismatch.hash, null)}
            >
              Replace draft
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-2xl border bg-card p-6">
          <p
            role="status"
            className="flex items-center justify-center gap-2 font-medium tabular-nums"
          >
            <SpinnerGapIcon className="size-4 text-primary motion-safe:animate-spin" />
            {percent === undefined
              ? clip.videoId
                ? "Checking your YouTube video…"
                : "Opening the original…"
              : percent === 100
                ? "Checking MP4…"
                : `Opening clip · ${percent}%`}
          </p>
          <progress
            className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
            aria-label="Opening clip"
            value={percent}
            max={100}
          />
          <p className="text-[13px] text-muted-foreground">
            You’ll edit a copy. Your original stays unchanged.
          </p>
          <Button
            variant="outline"
            onClick={() => {
              request.current?.abort()
              fallback()
            }}
          >
            Cancel
          </Button>
        </div>
      )}
    </section>
  )
}
