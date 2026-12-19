import * as React from "react"
import { FilmStripIcon, SpinnerGapIcon } from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { ExportLabel, PublishCut } from "@/components/publish-cut"
import type { Clip } from "@/lib/api"
import { hasQuickEdit } from "@/lib/edit-upload"
import { openTimeline, renderTimeline, type Draft } from "@/lib/filmcraft"

const snapshot = "BetterClips-autosave.fcproj"

// Opening a project creates a new revision history, even for a recovered edit.
type TimelineDraft = Draft & { edited?: boolean }

function RenderProgress({
  progress,
  cancel,
}: {
  progress: number
  cancel: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span role="status" className="font-medium tabular-nums">
        Rendering MP4 · {progress}%
      </span>
      <progress
        className="h-1.5 w-24 appearance-none overflow-hidden rounded-full bg-muted accent-primary sm:w-44 [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
        aria-label="Rendering MP4"
        value={progress}
        max={100}
      />
      <Button variant="outline" size="sm" onClick={cancel}>
        Cancel
      </Button>
    </div>
  )
}

function useProjectHistory(
  frame: React.RefObject<HTMLIFrameElement | null>,
  ready: boolean,
  initialEdit: boolean,
  onSaveError: () => void
) {
  const baseline = React.useRef<number | undefined>(undefined)
  const edited = React.useRef(initialEdit)
  const reportFailure = React.useEffectEvent(onSaveError)

  // Importing the source itself changes FilmCraft's revision. Measure from
  // the opened timeline, not the empty project or the dirty indicator.
  const inspect = React.useCallback(
    async (engine: NonNullable<Window["filmcraft"]>) => {
      const { revision } = await engine.execute("project.inspect")
      baseline.current ??= revision
      edited.current = initialEdit || revision !== baseline.current

      return revision
    },
    [initialEdit]
  )

  React.useEffect(() => {
    const engine = frame.current?.contentWindow?.filmcraft

    if (!ready || !engine) return
    let savedRevision: number | undefined
    let closed = false

    async function autosave() {
      if (!engine) return

      try {
        const revision = await inspect(engine)

        if (closed || revision === savedRevision) return
        await engine.execute("file.saveCopy", { path: `/exports/${snapshot}` })
        savedRevision = revision
      } catch {
        if (!closed) reportFailure()
      }
    }

    void autosave()
    const interval = window.setInterval(autosave, 3000)

    return () => {
      closed = true
      clearInterval(interval)
    }
  }, [ready, inspect, frame])

  return { edited, inspect }
}

export function Timeline({
  clip,
  file,
  draft,
  save,
  autoExport,
  onFailure,
  onSaveError,
}: {
  clip: Clip | null
  file: File
  draft: TimelineDraft
  save: (draft: TimelineDraft) => void
  autoExport: boolean
  onFailure: () => void
  onSaveError: () => void
}) {
  const [error, setError] = React.useState("")
  const [ready, setReady] = React.useState(false)
  const [progress, setProgress] = React.useState<number | null>(null)

  const [cut, setCut] = React.useState<{
    file: File
    url: string
    edited: boolean
  } | null>(null)

  const [review, setReview] = React.useState(false)
  const frame = React.useRef<HTMLIFrameElement>(null)
  const lastExport = React.useRef<HTMLButtonElement>(null)

  const { edited, inspect } = useProjectHistory(
    frame,
    ready,
    draft.edited ?? hasQuickEdit(draft.edit),
    onSaveError
  )

  const render = React.useRef<{
    controller: AbortController
    name: string
    edited: boolean
  } | null>(null)

  const [title] = React.useState(
    clip?.title ?? file.name.replace(/\.mp4$/i, "")
  )

  React.useEffect(
    () => () => {
      if (cut) URL.revokeObjectURL(cut.url)
    },
    [cut]
  )

  const exportCut = React.useCallback(async () => {
    const engine = frame.current?.contentWindow?.filmcraft

    if (!engine || render.current) return
    const controller = new AbortController()
    const name = `BetterClips-${crypto.randomUUID()}.mp4`
    render.current = { controller, name, edited: false }
    setProgress(0)
    setError("")

    try {
      await inspect(engine)

      if (render.current?.name !== name) return
      render.current.edited = edited.current
      await renderTimeline(engine, name, controller.signal, (value) => {
        if (render.current?.name === name) setProgress(value)
      })
      // The bridge flushes the file on a subsequent frame.
      window.setTimeout(() => {
        if (render.current?.name === name) {
          render.current = null
          setProgress(null)
          setError("No MP4 came back. Try File → Export → Media in FilmCraft.")
        }
      }, 5000)
    } catch (e) {
      if (render.current?.name !== name) return
      render.current = null
      setProgress(null)
      setError(
        e instanceof Error
          ? e.message
          : "Couldn’t render this timeline. Check the video tracks and try again."
      )
    }
  }, [edited, inspect])

  React.useEffect(() => {
    const controller = new AbortController()

    const timeout = window.setTimeout(
      () =>
        setError(
          "FilmCraft is taking longer than expected. Wait or choose the file again."
        ),
      60000
    )

    let dirty = false

    function warn(e: BeforeUnloadEvent) {
      if (dirty || render.current) e.preventDefault()
    }

    function message(event: MessageEvent) {
      const editor = frame.current?.contentWindow

      if (
        !editor ||
        event.origin !== location.origin ||
        event.source !== editor ||
        !event.data
      )
        return
      const { type, bytes, name } = event.data

      if (type === "filmcraft:ready") {
        void openTimeline(editor, file, title, draft, controller.signal)
          .then(async () => {
            if (controller.signal.aborted || !editor.filmcraft) return
            await inspect(editor.filmcraft)

            if (controller.signal.aborted) return
            clearTimeout(timeout)
            setError("")
            setReady(true)

            if (autoExport) void exportCut()
          })
          .catch((e) => {
            clearTimeout(timeout)

            if (!controller.signal.aborted)
              setError(e.message || "Couldn’t open the timeline.")
          })
      } else if (type === "filmcraft:failed") {
        clearTimeout(timeout)
        setError(
          "FilmCraft couldn’t start. Enable browser graphics acceleration and try again."
        )
      } else if (type === "filmcraft:dirty") dirty = event.data.dirty === true
      else if (
        type === "filmcraft:save" &&
        bytes instanceof ArrayBuffer &&
        bytes.byteLength &&
        name
      ) {
        if (/\.fcproj$/i.test(name)) {
          save({
            ...draft,
            project: new TextDecoder().decode(bytes),
            edited: edited.current,
          })

          if (name === snapshot) return
        }

        if (/\.mp4$/i.test(name)) {
          // A cancelled job may still flush a file after a new job starts.
          const hosted = /^BetterClips-[\da-f-]{36}\.mp4$/i.test(name)

          if (hosted && render.current?.name !== name) return

          // Only our own render has a known edit state at export time.
          const renderedEdit = hosted && render.current?.edited === true

          if (hosted) {
            render.current = null
            setProgress(null)
          }

          const exported = new File(
            [bytes],
            hosted ? `${title} — cut.mp4` : name,
            { type: "video/mp4" }
          )

          setCut({
            file: exported,
            url: URL.createObjectURL(exported),
            edited: renderedEdit,
          })
          setReview(true)
          setError("")
        } else {
          downloadFile(new Blob([bytes]), name)
        }
      }
    }

    window.addEventListener("message", message)
    window.addEventListener("beforeunload", warn)

    return () => {
      controller.abort()
      render.current?.controller.abort()
      clearTimeout(timeout)
      window.removeEventListener("message", message)
      window.removeEventListener("beforeunload", warn)
    }
  }, [file, title, draft, save, autoExport, exportCut, edited, inspect])

  return (
    <>
      <div className="flex min-h-12 flex-wrap items-center justify-end gap-x-3 gap-y-2 border-b bg-card px-4 py-2 text-[13px] sm:px-6">
        <h1 className="mr-auto flex items-center gap-2 text-sm font-semibold">
          <FilmStripIcon className="size-4 text-muted-foreground" /> FilmCraft
        </h1>
        {error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {error}
          </p>
        )}
        {!ready && error ? (
          <Button variant="outline" size="sm" onClick={onFailure}>
            Choose file again
          </Button>
        ) : !ready ? (
          <span
            role="status"
            className="flex items-center gap-2 text-muted-foreground"
          >
            <SpinnerGapIcon className="size-4 motion-safe:animate-spin" />{" "}
            Opening FilmCraft…
          </span>
        ) : (
          <>
            {!error && progress === null && (
              <p className="hidden text-muted-foreground lg:block">
                Export to review your finished cut before saving.
              </p>
            )}
            {cut && (
              <Button
                ref={lastExport}
                variant="outline"
                size="sm"
                onClick={() => setReview(true)}
              >
                Last export
              </Button>
            )}
            {progress === null ? (
              <Button size="sm" onClick={exportCut}>
                <ExportLabel />
              </Button>
            ) : (
              <RenderProgress
                progress={progress}
                cancel={() => {
                  render.current?.controller.abort()
                  render.current = null
                  setProgress(null)
                }}
              />
            )}
          </>
        )}
      </div>
      <iframe
        ref={frame}
        title="FilmCraft video editor"
        src="/filmcraft/0.18.0/?host=parent"
        // The pinned self-hosted bridge requires the same origin. Popups and top navigation remain blocked.
        // react-doctor-disable-next-line react-doctor/iframe-missing-sandbox
        sandbox="allow-scripts allow-same-origin allow-downloads"
        allow="fullscreen"
        className="min-h-[70dvh] w-full flex-1 border-0"
        style={{ height: "calc(100dvh - 6.6rem)" }}
      />
      {cut && (
        <PublishCut
          key={cut.url}
          file={cut.file}
          preview={cut.url}
          edited={cut.edited}
          clip={clip}
          returnFocus={lastExport}
          open={review}
          onOpenChange={setReview}
        />
      )}
    </>
  )
}

function downloadFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
