import * as React from "react"
import {
  CaretUpDownIcon,
  DesktopIcon,
  FilmStripIcon,
  GearSixIcon,
  ListIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  SunIcon,
  TagIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react"

import { Wordmark } from "@/components/brand"
import type { SettingsTab } from "@/components/settings-dialog"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import type { Clip } from "@/lib/api"
import { useAccount } from "@/lib/settings"
import type { LibraryFilter } from "@/lib/view"

const navItem =
  "flex h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-sm font-[480] text-foreground/85 transition-colors hover:bg-sidebar-accent hover:text-foreground aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary lg:h-9 [&>svg]:size-[17px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground aria-pressed:[&>svg]:text-current"

const sectionLabel =
  "mt-5 mb-1 px-2.5 text-xs font-medium text-muted-foreground"

const countLabel =
  "ml-auto text-[13px] font-normal text-muted-foreground tabular-nums"

export function LibraryNav({
  clips,
  categories,
  filter,
  onFilter,
  onSearch,
  onSettings,
}: {
  clips: Clip[] | undefined
  categories: { name: string; count: number }[]
  filter: LibraryFilter
  onFilter: (next: LibraryFilter) => void
  onSearch: () => void
  onSettings: (tab: SettingsTab) => void
}) {
  const [open, setOpen] = React.useState(false)
  const { setTheme } = useTheme()
  const account = useAccount()
  const name = account?.email
  const paired = !!account?.devices.length

  function select(next: LibraryFilter) {
    setOpen(false)
    onFilter(next)
    window.scrollTo(0, 0)
  }

  function settings(tab: SettingsTab) {
    setOpen(false)
    onSettings(tab)
  }

  const content = (
    <div className="flex h-full flex-col overflow-y-auto px-3">
      <a
        href="/"
        aria-label="Better Clips home"
        className="flex h-16 w-fit shrink-0 items-center px-2.5 lg:h-18"
      >
        <Wordmark />
      </a>
      <button
        type="button"
        onClick={() => {
          setOpen(false)
          onSearch()
        }}
        className="flex h-9 shrink-0 items-center gap-2.5 rounded-lg border bg-background px-2.5 text-sm text-muted-foreground transition-colors hover:border-input hover:text-foreground"
      >
        <MagnifyingGlassIcon className="size-4" /> Search clips
        <Kbd className="ml-auto hidden lg:inline-flex">/</Kbd>
      </button>
      <nav
        aria-label="Clip library"
        className="min-h-36 flex-1 overflow-y-auto py-4"
      >
        <button
          className={navItem}
          aria-pressed={filter === null}
          aria-label="All clips"
          onClick={() => select(null)}
        >
          <FilmStripIcon weight={filter === null ? "fill" : "regular"} /> All
          clips
          <span className={countLabel}>{clips?.length}</span>
        </button>
        {account?.importsEnabled && (
          <a
            className={navItem}
            href="/apps/?edit=youtube"
            title="Import a separate video you own. To edit an OBS replay, choose Edit in FilmCraft on its card."
          >
            <YoutubeLogoIcon /> Import from YouTube
          </a>
        )}
        {!!categories.length && <h2 className={sectionLabel}>Categories</h2>}
        {categories.map(({ name, count }) => (
          <button
            key={name}
            className={navItem}
            aria-label={name || "No category"}
            title={name || "No category"}
            aria-pressed={filter === name}
            onClick={() => select(name)}
          >
            <TagIcon />
            <span className="truncate">{name || "No category"}</span>
            <span className={countLabel}>{count}</span>
          </button>
        ))}
      </nav>
      <div className="border-t py-3">
        <button
          className={navItem}
          onClick={() => settings(paired ? "account" : "obs")}
        >
          <DesktopIcon /> OBS Studio
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            {paired && <span className="size-1.5 rounded-full bg-primary" />}
            {paired ? "Paired" : "Set up"}
          </span>
        </button>
        <div className="flex items-center gap-1">
          <button
            className={navItem}
            aria-label="Settings"
            onClick={() => settings("account")}
          >
            <GearSixIcon /> Settings
          </button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label="Switch between light and dark"
            title="Switch between light and dark"
            onClick={() =>
              setTheme(
                document.documentElement.classList.contains("dark")
                  ? "light"
                  : "dark"
              )
            }
          >
            <SunIcon className="hidden dark:block" />
            <MoonIcon className="dark:hidden" />
          </Button>
        </div>
        {name && (
          <button
            className="mt-2 flex w-full items-center gap-2.5 rounded-lg p-2 text-left transition-colors hover:bg-sidebar-accent"
            title={name}
            onClick={() => settings("account")}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-sm font-semibold">
              {name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{name}</span>
              <span className="block text-xs text-muted-foreground">
                Better Clips account
              </span>
            </span>
            <CaretUpDownIcon className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </button>
        )}
      </div>
    </div>
  )

  return (
    <>
      <aside className="fixed inset-y-0 left-0 hidden w-56 border-r bg-sidebar lg:block xl:w-60">
        {content}
      </aside>
      <Button
        size="icon-sm"
        variant="ghost"
        className="lg:hidden"
        aria-label="Open navigation"
        onClick={() => setOpen(true)}
      >
        <ListIcon className="size-5" />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="top-0 left-0 block h-dvh w-72 translate-x-0 translate-y-0 rounded-none bg-sidebar p-0 data-open:slide-in-from-left-3 data-closed:slide-out-to-left-3">
          <DialogTitle className="sr-only">Library navigation</DialogTitle>
          {content}
        </DialogContent>
      </Dialog>
    </>
  )
}
