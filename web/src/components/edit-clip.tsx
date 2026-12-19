import * as React from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  FileVideoIcon,
  FolderOpenIcon,
  LockSimpleIcon,
} from "@phosphor-icons/react"
import { Wordmark } from "@/components/brand"
import { SignIn } from "@/components/sign-in"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { YouTubeSource } from "@/components/youtube-source"
import { QuickEditor } from "@/components/editor-quick"
import { Timeline } from "@/components/editor-timeline"
import { ImportButton, SourceDownload } from "@/components/source-download"
import {
  api,
  currentAccount,
  SignInError,
  youtubeStudioUrl,
  type Clip,
} from "@/lib/api"
import { useMe } from "@/lib/settings"
import { fingerprint, type Draft } from "@/lib/filmcraft"
import { loadSample, sampleName } from "@/lib/sample"

export default function EditClip({ id }: { id: string }) {
  if (id === "youtube") return <YouTubeSource />

  return id === "new" ? <EditSession clip={null} /> : <LibraryEdit id={id} />
}

function LibraryEdit({ id }: { id: string }) {
  const {
    data: clip,
    error,
    isPending,
  } = useQuery({
    queryKey: ["editor-clip", id],
    queryFn: () => api.editorClip(id),
    refetchInterval: 30_000,
    retry: false,
  })

  if (error instanceof SignInError) return <SignIn />

  if (!clip)
    return (
      <main className="mx-auto max-w-lg p-8">
        <p role="status" className="mb-5">
          {isPending
            ? "Opening clip…"
            : (error?.message ?? "This clip isn’t in your library.")}
        </p>
        <a className={buttonVariants({ variant: "outline" })} href="/apps/">
          Back to library
        </a>
      </main>
    )

  return <EditSession key={id} clip={clip} />
}

function readDraft(key: string, guest: boolean): Draft | null {
  try {
    const storage = guest ? sessionStorage : localStorage
    const value = JSON.parse(storage.getItem(key) ?? "null")

    return value?.fingerprint && value.edit && /\.mp4$/i.test(value.name)
      ? value
      : null
  } catch {
    return null
  }
}

function EditSession({ clip }: { clip: Clip | null }) {
  const { data: account, isFetched } = useMe()

  // PublishCut refetches the account. A signed-out retry must not unmount the render.
  if (!isFetched)
    return (
      <p className="p-6 text-sm" role="status">
        Opening editor…
      </p>
    )
  const owner = account && currentAccount()
  const draftKey = `better-clips:filmcraft:1:${owner ?? "guest"}:${clip?.proof ? clip.videoId : (clip?.id ?? "new")}`

  return (
    <Workspace key={draftKey} draftKey={draftKey} guest={!owner} clip={clip} />
  )
}

function EditorBackLink({
  clip,
  guest,
}: {
  clip: Clip | null
  guest: boolean
}) {
  const [href, label] =
    clip && !clip.proof
      ? [
          `/apps/#/clip/${encodeURIComponent(clip.key)}`,
          "Back to original clip",
        ]
      : guest
        ? ["/", "Back to home"]
        : ["/apps/", "Back to library"]

  return (
    <a
      href={href}
      className="flex shrink-0 items-center gap-3 rounded-md text-sm hover:text-primary"
      aria-label={label}
      title={label}
    >
      <ArrowLeftIcon className="size-4" />
      <Wordmark />
    </a>
  )
}

function Workspace({
  clip,
  draftKey,
  guest,
}: {
  clip: Clip | null
  draftKey: string
  guest: boolean
}) {
  const [draft, setDraft] = React.useState(() => readDraft(draftKey, guest))
  // Only the first visit can start an import. Change file returns to the picker.
  const [file, setFile] = React.useState<File | null>()
  const [mode, setMode] = React.useState<"quick" | "full" | "export">("quick")
  const [saveFailed, setSaveFailed] = React.useState(false)
  const content = React.useRef<HTMLDivElement>(null)
  const conflict = React.useRef(false)
  const screen = file ? mode : "picker"
  const previousScreen = React.useRef(screen)

  React.useEffect(() => {
    if (screen !== previousScreen.current) {
      content.current?.focus()
      previousScreen.current = screen
    }
  }, [screen])

  // Another tab may have saved a newer draft while the MP4 was downloading.
  React.useEffect(() => {
    if (guest) return

    function changed(event: StorageEvent) {
      if (event.key !== draftKey) return
      conflict.current = true
      setSaveFailed(true)
    }

    window.addEventListener("storage", changed)

    return () => window.removeEventListener("storage", changed)
  }, [draftKey, guest])

  const save = React.useCallback(
    (next: Draft) => {
      if (conflict.current) return

      try {
        const storage = guest ? sessionStorage : localStorage
        storage.setItem(draftKey, JSON.stringify(next))
        setSaveFailed(false)
      } catch {
        setSaveFailed(true)
      }
    },
    [draftKey, guest]
  )

  return (
    <main className="flex min-h-dvh flex-col bg-stage">
      <header className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1.5 border-b bg-background px-4 py-2 sm:px-6">
        <EditorBackLink clip={clip} guest={guest} />
        <span className="border-l pl-4 text-sm font-medium text-muted-foreground max-sm:hidden">
          Video editor
        </span>
        {file && (
          <>
            <div className="flex min-w-0 flex-1 items-center gap-3 max-md:order-last max-md:basis-full">
              <span
                className="truncate text-[13px] font-medium"
                title={clip?.title ?? file.name}
              >
                {clip?.title ?? file.name}
              </span>
              <span
                role="status"
                className="ml-auto max-w-2/3 shrink-0 text-right text-xs text-muted-foreground"
              >
                {saveFailed
                  ? "Autosave unavailable · Save a project copy"
                  : guest
                    ? "Autosaving in this tab only"
                    : "Autosaving on this device"}
              </span>
            </div>
            {mode === "quick" && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => setFile(null)}
              >
                Change file
              </Button>
            )}
          </>
        )}
      </header>
      <div
        ref={content}
        tabIndex={-1}
        className="flex flex-1 flex-col focus:outline-none"
      >
        {!file || !draft ? (
          <SourcePicker
            clip={guest ? null : clip}
            autoImport={file === undefined}
            saved={draft}
            start={(source, next) => {
              setFile(source)
              setDraft(next)

              if (next !== draft) save(next)
              setMode(next.project ? "full" : "quick")
            }}
          />
        ) : mode === "quick" ? (
          <QuickEditor
            file={file}
            imported={!clip}
            edit={draft.edit}
            change={(edit) => {
              const next = { ...draft, edit }
              setDraft(next)
              save(next)
            }}
            open={(render) => setMode(render ? "export" : "full")}
          />
        ) : (
          <Timeline
            clip={clip}
            file={file}
            draft={draft}
            save={save}
            autoExport={mode === "export"}
            onFailure={() => {
              setFile(null)
              setDraft(readDraft(draftKey, guest))
            }}
            onSaveError={() => setSaveFailed(true)}
          />
        )}
      </div>
    </main>
  )
}

function SourceIntro({
  clip,
  recover,
  fresh,
}: {
  clip: Clip | null
  recover: Draft | null
  fresh: boolean
}) {
  let description: React.ReactNode

  if (recover) {
    description = clip?.canImport ? (
      "Reopen this clip or relink the same MP4. Your draft is saved on this device."
    ) : (
      <>
        Choose{" "}
        <strong className="font-medium text-foreground">{recover.name}</strong>{" "}
        again. Your draft contains the edits, not the video.
      </>
    )
  } else if (fresh)
    description =
      "Opening a new MP4 replaces your previous draft on this device."
  else if (clip?.videoId && !clip.canImport)
    description =
      "Direct import isn’t available for this replay. Choose its MP4 from OBS or download it from YouTube Studio. You don’t need to share a folder."
  else if (clip)
    description = "Edit a copy on this device. Your original stays unchanged."
  else
    description =
      "Trim a clip, add text or make a vertical Short. You can save the MP4 without signing in."

  return (
    <div className="text-center">
      <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl">
        {recover ? "Resume your edit" : (clip?.title ?? "Edit a video")}
      </h1>
      <p className="mx-auto mt-2 max-w-md leading-relaxed text-pretty wrap-anywhere text-muted-foreground">
        {description}
      </p>
    </div>
  )
}

function SourcePicker({
  clip,
  autoImport,
  saved,
  start,
}: {
  clip: Clip | null
  autoImport: boolean
  saved: Draft | null
  start: (source: File, next: Draft) => void
}) {
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [fresh, setFresh] = React.useState(false)
  const recover = fresh ? null : saved
  const sourceId = clip?.canImport ? clip.id : undefined

  const [download, setDownload] = React.useState<{
    sourceId?: string
    error?: string
  }>({
    sourceId: autoImport ? sourceId : undefined,
  })

  // A library refresh can revoke eligibility. Never restart on a later refresh.
  if (download.sourceId && download.sourceId !== sourceId) setDownload({})

  function open(source: File, hash: string, draft: Draft | null) {
    if (draft) {
      if (hash !== draft.fingerprint) {
        setError(
          "That file doesn’t match the original recording. Your draft is unchanged."
        )

        return
      }

      // FilmCraft resolves media by its original virtual filename.
      start(new File([source], draft.name, { type: "video/mp4" }), draft)
    } else
      start(source, {
        name: source.name,
        fingerprint: hash,
        edit: { start: 0, end: 0, volume: 100, vertical: false, text: "" },
      })
  }

  async function choose(input?: File | "sample") {
    if (!input || busy) return

    if (
      input !== "sample" &&
      (!input.size ||
        input.size > 512 * 1024 * 1024 ||
        !/\.mp4$/i.test(input.name))
    ) {
      setError("Choose a non-empty MP4 no larger than 512 MiB.")

      return
    }

    setBusy(true)
    setError("")

    try {
      const source = input === "sample" ? await loadSample() : input
      const hash = await fingerprint(source)

      open(source, hash, recover)
    } catch {
      setError(
        input === "sample"
          ? "Couldn’t open the sample. Try again or choose your own MP4."
          : "Couldn’t read this file. Try a local copy in a secure browser window."
      )
    } finally {
      setBusy(false)
    }
  }

  if (clip && download.sourceId)
    return (
      <SourceDownload
        clip={clip}
        recover={recover}
        open={open}
        fallback={(message) => setDownload({ error: message })}
      />
    )

  return (
    <section className="mx-auto my-auto w-full max-w-2xl space-y-6 px-4 py-8 text-sm sm:px-8 sm:py-12">
      <SourceIntro clip={clip} recover={recover} fresh={fresh} />
      {sourceId && (
        <ImportButton
          error={download.error}
          disabled={busy}
          onClick={() => {
            setError("")
            setDownload({ sourceId })
          }}
        />
      )}
      <LocalFile
        choose={choose}
        busy={busy}
        error={error}
        relink={!!recover}
        secondary={!!sourceId}
      />
      <div className="-mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <LockSimpleIcon className="size-4 shrink-0" />
          Editing keeps your video on this device.
        </p>
        {saved && (
          <Button
            variant="link"
            size="sm"
            disabled={busy}
            onClick={() => {
              setFresh(!fresh)
              setError("")
            }}
          >
            {fresh ? "Resume draft" : "Start a new edit"}
          </Button>
        )}
      </div>
      {clip?.videoId && (
        <div className="divide-y rounded-xl border bg-card px-4 text-[13px] sm:px-5">
          {clip.proof && (
            <p className="py-3 break-all">
              Verification line: <code>{clip.proof}</code>
            </p>
          )}
          <a
            className="flex items-center justify-between gap-2 py-4 font-medium hover:text-primary"
            href={youtubeStudioUrl(clip.videoId)}
            target="_blank"
            rel="noreferrer"
          >
            Open video details in YouTube Studio{" "}
            <ArrowSquareOutIcon className="size-4 shrink-0" />
          </a>
        </div>
      )}
      {!clip && (
        <SampleVideo
          recover={recover}
          busy={busy}
          onClick={() => void choose("sample")}
        />
      )}
    </section>
  )
}

function SampleVideo({
  recover,
  busy,
  onClick,
}: {
  recover: Draft | null
  busy: boolean
  onClick: () => void
}) {
  if (recover && recover.name !== sampleName) return null

  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="group mx-auto flex max-w-full items-center gap-3 rounded-lg text-left disabled:opacity-50"
    >
      <img
        src="/home/coast.webp"
        alt=""
        className="aspect-video w-20 rounded-md"
      />
      <span className="font-medium group-hover:text-primary">
        {recover ? "Resume with the sample" : "Try the sample video"}
        <span className="block text-xs font-normal text-muted-foreground">
          Sunset sprint · 30 seconds
        </span>
      </span>
    </button>
  )
}

function LocalFile({
  choose,
  busy,
  error,
  relink,
  secondary,
}: {
  choose: (input?: File) => Promise<void>
  busy: boolean
  error: string
  relink: boolean
  secondary: boolean
}) {
  const select = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)

  return (
    <div
      data-dragging={dragging}
      data-secondary={secondary}
      className="flex flex-col items-center rounded-2xl border border-dashed border-foreground/25 bg-card px-5 py-9 text-center transition-colors focus-within:border-primary data-[dragging=true]:border-primary data-[dragging=true]:bg-primary/10 data-[secondary=true]:py-6 sm:py-12"
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!(
          e.relatedTarget instanceof Node &&
          e.currentTarget.contains(e.relatedTarget)
        ))
          setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void choose(e.dataTransfer.files[0])
      }}
    >
      <FileVideoIcon className="size-10 text-primary" weight="duotone" />
      <p className="mt-3 text-lg font-semibold tracking-tight">
        Drop your MP4 here
      </p>
      <p className="mt-1 text-[13px] text-muted-foreground">Up to 512 MiB</p>
      <input
        ref={select}
        type="file"
        hidden
        accept=".mp4,video/mp4"
        onChange={(e) => {
          void choose(e.target.files?.[0])
          e.target.value = ""
        }}
      />
      <Button
        disabled={busy}
        variant={secondary ? "outline" : "default"}
        size="lg"
        className="mt-5"
        onClick={() => select.current?.click()}
      >
        <FolderOpenIcon />
        {busy ? "Checking file…" : relink ? "Relink MP4" : "Choose MP4"}
      </Button>
      {error && (
        <p role="alert" className="mt-3 text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
