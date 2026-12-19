import {
  DesktopIcon,
  FilmStripIcon,
  MoonIcon,
  PlugsConnectedIcon,
  SunIcon,
  UserCircleIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react"

import type { SettingsTab } from "@/components/settings-dialog"
import { Kbd } from "@/components/ui/kbd"
import { DialogClose } from "@/components/ui/dialog"
import { useTheme } from "@/components/theme-provider"
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { dayLabel, durationOf, formatDuration, type Clip } from "@/lib/api"
import { clipVisibility } from "@/lib/clip-actions"
import { useClipTime } from "@/lib/clock"

const THEMES = [
  { theme: "light", label: "Light theme", icon: SunIcon },
  { theme: "dark", label: "Dark theme", icon: MoonIcon },
  { theme: "system", label: "Match system theme", icon: DesktopIcon },
] as const

/* Opened with / or ⌘K: finds a clip by name or day, and runs app actions. */
export function SearchDialog({
  open,
  onOpenChange,
  clips,
  onOpenClip,
  onSettings,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  clips: Clip[]
  onOpenClip: (key: string) => void
  onSettings: (tab: SettingsTab) => void
}) {
  const { theme, setTheme } = useTheme()

  const run = (action: () => void) => () => {
    onOpenChange(false)
    action()
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Find a clip or run a command"
      className="top-[5dvh] max-w-[calc(100%-1rem)] translate-y-0 rounded-xl sm:top-[14dvh] sm:max-w-xl"
    >
      <Command
        loop
        filter={matchWords}
        className="relative [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:text-sm [&_[cmdk-item][aria-selected=true]]:bg-primary/10 [&_[data-slot=input-group]]:h-13 [&_[data-slot=input-group]]:bg-transparent [&_[data-slot=input-group]]:pl-2"
      >
        <CommandInput
          className="pr-14 text-base"
          placeholder="Search clips, days, commands…"
        />
        <DialogClose
          aria-label="Close"
          className="absolute top-2 right-2 flex h-9 items-center rounded-md px-2 text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <span className="sm:hidden">Close</span>
          <Kbd className="hidden sm:inline-flex">Esc</Kbd>
        </DialogClose>
        <CommandList className="max-h-[min(60dvh,26rem,84dvh-6rem)] scroll-py-2 p-2">
          <CommandEmpty className="px-4 py-10 text-sm text-muted-foreground">
            No results. Try a clip name, category or date.
          </CommandEmpty>
          {clips.length > 0 && (
            <CommandGroup heading="Clips">
              {clips.map((clip) => (
                <CommandItem
                  key={clip.key}
                  className="gap-3 [&>svg:last-child]:hidden"
                  value={clip.key}
                  keywords={[
                    clip.title,
                    clip.category,
                    clip.day,
                    dayLabel(clip.day),
                    clipVisibility(clip),
                    clip.videoId !== null
                      ? "YouTube original"
                      : "FilmCraft copy",
                  ]}
                  onSelect={run(() => onOpenClip(clip.key))}
                >
                  <ClipRow clip={clip} />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup heading="Settings">
            <CommandItem onSelect={run(() => onSettings("obs"))}>
              <PlugsConnectedIcon />
              Pair OBS
            </CommandItem>
            <CommandItem
              keywords={["google", "devices", "sign out"]}
              onSelect={run(() => onSettings("account"))}
            >
              <UserCircleIcon />
              Account and paired devices
            </CommandItem>
            {THEMES.map(({ theme: value, label, icon: Icon }) => (
              <CommandItem
                key={value}
                keywords={["theme", "appearance"]}
                data-checked={theme === value}
                onSelect={run(() => setTheme(value))}
              >
                <Icon />
                {label}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
        <div className="hidden items-center justify-end gap-1.5 border-t px-4 py-2 text-xs text-muted-foreground sm:flex">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> Navigate <Kbd className="ml-3">↵</Kbd> Select
        </div>
      </Command>
    </CommandDialog>
  )
}

/* Every typed word must appear somewhere in the item. cmdk's default fuzzy
 * match finds letters scattered across a whole clip path, so "light" would
 * match "Just Chatting" before the Light theme command. */
function matchWords(value: string, search: string, keywords?: string[]) {
  const text = [value, ...(keywords ?? [])].join(" ").toLowerCase()

  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
    ? 1
    : 0
}

function ClipRow({ clip }: { clip: Clip }) {
  const clipTime = useClipTime()
  const original = clip.videoId !== null
  const duration = durationOf(clip)

  return (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        {original ? <YoutubeLogoIcon /> : <FilmStripIcon />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm font-semibold">{clip.title}</span>
        <span className="truncate text-[13px] text-muted-foreground tabular-nums">
          {clipVisibility(clip)}
          {original && " on YouTube"} · {clip.category && `${clip.category} · `}
          {dayLabel(clip.day)} · {clipTime(clip.time)}
        </span>
      </span>
      {duration > 0 && (
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {formatDuration(duration)}
        </span>
      )}
    </>
  )
}
