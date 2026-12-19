import * as React from "react"
import {
  ArchiveIcon,
  FilmSlateIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from "@phosphor-icons/react"
import { toast } from "sonner"

import { ClipGrid } from "@/components/clip-grid"
import { ClipToolbar } from "@/components/clip-toolbar"
import { LibraryNav } from "@/components/library-nav"
import { ObsSteps } from "@/components/setup-guide"
import type { SettingsTab } from "@/components/settings-dialog"
import { SignIn } from "@/components/sign-in"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { Skeleton } from "@/components/ui/skeleton"
import { UploadsButton } from "@/components/uploads-button"
import { SignInError, type Clip } from "@/lib/api"
import { useClips, useNewClipToasts } from "@/lib/clips"
import { useMe } from "@/lib/settings"
import {
  byNewest,
  type LibraryFilter,
  sortsByDay,
  useCategories,
  useGlobalKeys,
  useOpenClipSync,
  usePage,
  useSort,
  useVisibleClips,
} from "@/lib/view"

/* The viewer and dialogs load after first paint, then preload while the
 * browser is idle, so the grid shows fast and opening them stays instant. */
const loadViewer = () => import("@/components/clip-viewer")
const loadSettings = () => import("@/components/settings-dialog")
const loadSearch = () => import("@/components/search-dialog")

const ClipViewer = React.lazy(() =>
  loadViewer().then((m) => ({ default: m.ClipViewer }))
)

const SettingsDialog = React.lazy(() =>
  loadSettings().then((m) => ({ default: m.SettingsDialog }))
)

const SearchDialog = React.lazy(() =>
  loadSearch().then((m) => ({ default: m.SearchDialog }))
)

const loadPages = () => import("@/components/info-pages")

const Faq = React.lazy(() => loadPages().then((m) => ({ default: m.Faq })))

const Privacy = React.lazy(() =>
  loadPages().then((m) => ({ default: m.Privacy }))
)

const Terms = React.lazy(() => loadPages().then((m) => ({ default: m.Terms })))

const Home = React.lazy(() =>
  import("@/components/home").then((m) => ({ default: m.Home }))
)

const PAGES = { home: Home, faq: Faq, privacy: Privacy, terms: Terms }
const EditClip = React.lazy(() => import("@/components/edit-clip"))

function usePreload() {
  React.useEffect(() => {
    const preload = () => {
      void loadViewer()
      void loadSettings()
      void loadSearch()
    }

    if (typeof requestIdleCallback === "undefined") {
      const timer = setTimeout(preload, 1500)

      return () => clearTimeout(timer)
    }

    const id = requestIdleCallback(preload, { timeout: 3000 })

    return () => cancelIdleCallback(id)
  }, [])
}

/* Show any sign-in error once, then tidy the address bar. */
function useAuthFlash() {
  React.useEffect(() => {
    const params = new URLSearchParams(location.search)
    const error = params.get("auth_error")
    const connected = params.has("connected")

    if (error) toast.error(error, { id: "auth" })

    if (error || connected)
      history.replaceState(null, "", location.pathname + location.hash)
  }, [])
}

/* The homepage, the FAQ, the privacy policy and the terms open without
 * signing in, and without loading any clips. */
export default function App() {
  const page = usePage()

  if (page) {
    const Page = PAGES[page]

    return (
      <React.Suspense>
        <Page />
      </React.Suspense>
    )
  }

  const edit = new URLSearchParams(location.search).get("edit")

  if (edit)
    return (
      <React.Suspense
        fallback={
          <p role="status" className="p-8">
            Opening clip…
          </p>
        }
      >
        <EditClip id={edit} />
      </React.Suspense>
    )

  return <Library />
}

function useLibraryFilter(clips: Clip[] | undefined) {
  const [chosen, setFilter] = React.useState<LibraryFilter>(null)
  const categories = useCategories(clips)

  const filter = categories.some((c) => c.name === chosen) ? chosen : null
  const label = filter === null ? "All clips" : filter || "No category"

  return { categories, filter, setFilter, label }
}

function Library() {
  const { data: clips, isPending, error, notice, returning } = useClips()
  const [searchOpen, setSearchOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsTab, setSettingsTab] = React.useState<SettingsTab>("obs")
  const [sort, setSort] = useSort()

  const [list, setList] = React.useState(
    () => localStorage.getItem("clips:view") === "list"
  )

  const { categories, filter, setFilter, label } = useLibraryFilter(clips)
  const visible = useVisibleClips(clips, sort, filter)
  const { clip, openClip } = useOpenClipSync(clips)
  const openSearch = React.useCallback(() => setSearchOpen(true), [])

  const searchable = React.useMemo(
    () => [...(clips ?? [])].sort(byNewest),
    [clips]
  )

  useNewClipToasts(clips, openClip)
  useGlobalKeys(!clip && !settingsOpen && !searchOpen, openSearch)
  usePreload()
  useAuthFlash()

  if (error instanceof SignInError) return <SignIn />

  const index = clip ? visible.findIndex((c) => c.key === clip.key) : -1

  const navigate = (from: Clip, step: number) => {
    const next = visible[visible.findIndex((c) => c.key === from.key) + step]

    if (next) openClip(next.key)
  }

  const openSettings = (tab: SettingsTab) => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  return (
    <div className="min-h-svh [--gutter:clamp(1rem,2.45vw,2.5rem)] lg:pl-56 xl:pl-60">
      <header className="sticky top-0 z-30 border-b bg-background">
        <div className="mx-auto flex h-16 max-w-[1800px] items-center gap-1 px-2 sm:h-18 sm:gap-3 sm:px-(--gutter)">
          <LibraryNav
            clips={clips}
            categories={categories}
            filter={filter}
            onFilter={setFilter}
            onSearch={openSearch}
            onSettings={openSettings}
          />
          <h1
            title={label}
            className="min-w-0 truncate text-[clamp(1.25rem,1rem+0.65vw,1.8rem)] leading-[1.18] font-[560] tracking-normal"
          >
            {label}
          </h1>
          {!!visible.length && (
            <span className="hidden text-base font-medium text-muted-foreground tabular-nums sm:block">
              {visible.length}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <Button
              className="lg:hidden"
              variant="ghost"
              size="icon-sm"
              aria-label="Search clips"
              onClick={openSearch}
            >
              <MagnifyingGlassIcon />
            </Button>
            <UploadsButton />
            <a
              href="/apps/?edit=new"
              className={buttonVariants({
                size: "sm",
                className: "max-sm:h-9 max-sm:px-2",
              })}
            >
              <PlusIcon weight="bold" /> Import video
            </a>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1800px] px-(--gutter) pt-4 pb-20 sm:pt-5">
        {notice && (
          <p
            role="status"
            className="mb-5 rounded-lg border bg-muted px-4 py-3 text-sm"
          >
            {notice}
          </p>
        )}
        <ClipsBody
          returning={Boolean(returning)}
          clips={clips}
          visible={visible}
          pending={isPending}
          error={error}
          onOpen={(c) => openClip(c.key)}
          list={list}
          toolbar={
            <ClipToolbar
              sort={sort}
              onSort={setSort}
              list={list}
              onLayout={(next) => {
                setList(next)
                localStorage.setItem("clips:view", next ? "list" : "grid")
              }}
            />
          }
          byDay={sortsByDay(sort)}
        />
      </main>

      <React.Suspense>
        <ClipViewer
          clip={clip}
          onClose={() => openClip(null)}
          onNavigate={navigate}
          hasPrev={index > 0}
          hasNext={index >= 0 && index < visible.length - 1}
        />
        {searchOpen && (
          <SearchDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            clips={searchable}
            onOpenClip={openClip}
            onSettings={openSettings}
          />
        )}
        {settingsOpen && (
          <SettingsDialog
            open={settingsOpen}
            tab={settingsTab}
            onOpenChange={setSettingsOpen}
            onTab={setSettingsTab}
          />
        )}
      </React.Suspense>
    </div>
  )
}

function ClipsBody({
  returning,
  clips,
  visible,
  pending,
  error,
  onOpen,
  toolbar,
  byDay,
  list,
}: {
  clips: Clip[] | undefined
  returning: boolean
  visible: Clip[]
  pending: boolean
  error: Error | null
  onOpen: (clip: Clip) => void
  toolbar: React.ReactNode
  byDay: boolean
  list: boolean
}) {
  const { data: account, isPending: loadingAccount } = useMe()

  if (error && !clips?.length)
    return (
      <Empty
        icon={ArchiveIcon}
        title="Couldn't load your clips"
        body={error.message}
      />
    )

  if (pending || !clips) return <GridSkeleton />

  if (!clips.length && loadingAccount) return <GridSkeleton />

  if (visible.length)
    return (
      <ClipGrid
        clips={visible}
        byDay={byDay}
        onOpen={onOpen}
        list={list}
        toolbar={toolbar}
      />
    )

  if (returning && account?.devices.length)
    return (
      <Empty
        icon={FilmSlateIcon}
        title="No clips"
        body="Save a replay in OBS to add its YouTube link here, or import a video to edit a private copy."
      />
    )

  return (
    <div className="mx-auto max-w-md py-8 sm:py-14">
      <FilmSlateIcon className="mb-4 size-8 text-primary" />
      <h2 className="text-2xl font-[560]">No clips yet</h2>
      <p className="mt-2 mb-6 text-[15px] leading-relaxed text-muted-foreground">
        OBS adds your YouTube replays here. Choose <b>Edit in FilmCraft</b> to
        make a private copy, or <b>Import video</b> to start with a local file.
      </p>
      {account?.devices.length ? (
        <p className="rounded-lg bg-muted p-4 text-sm leading-relaxed">
          OBS is paired. Click <b>Start Replay Buffer</b> in OBS, then press{" "}
          <b>Ctrl + Alt + R</b> to save a replay. OBS requests an unlisted
          YouTube upload. Anyone with the link can watch an unlisted video.
        </p>
      ) : (
        <ObsSteps />
      )}
    </div>
  )
}

function Empty({
  icon: Icon,
  title,
  body,
}: {
  icon: React.ElementType
  title: string
  body: string
}) {
  return (
    <div className="flex flex-col items-center py-24 text-center" role="status">
      <Icon className="mb-4 size-8 text-primary" />
      <h2 className="text-2xl font-[560]">{title}</h2>
      <p className="mt-2 max-w-sm text-[15px] wrap-anywhere text-muted-foreground">
        {body}
      </p>
    </div>
  )
}

const SKELETONS = ["a", "b", "c", "d", "e", "f", "g", "h"]

function GridSkeleton() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-x-4 gap-y-7 pt-12 xl:gap-x-5">
      {SKELETONS.map((id) => (
        <div key={id} className="flex flex-col gap-2.5">
          <Skeleton className="aspect-video w-full rounded-lg" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  )
}
