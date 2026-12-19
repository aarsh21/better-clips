import { APP_PATH } from "@/lib/view"
import * as React from "react"
import { DesktopIcon, MoonIcon, SunIcon } from "@phosphor-icons/react"
import { useMutation, useQueryClient } from "@tanstack/react-query"

import { InfoLinks } from "@/components/sign-in"
import { ObsSteps } from "@/components/setup-guide"
import { Segmented } from "@/components/segmented"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useTheme } from "@/components/theme-provider"
import { formatClock, setClock, useClock } from "@/lib/clock"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { announceAccountChange, api } from "@/lib/api"
import { useMe } from "@/lib/settings"

export type SettingsTab = "obs" | "account" | "appearance"

export function SettingsDialog({
  open,
  tab,
  onOpenChange,
  onTab,
}: {
  open: boolean
  tab: SettingsTab
  onOpenChange: (open: boolean) => void
  onTab: (tab: SettingsTab) => void
}) {
  const { data: account } = useMe()

  const signOut = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      announceAccountChange()
      location.assign(APP_PATH)
    },
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Pinned near the top, so switching tabs or connecting OBS changes the
          height downwards instead of making the dialog jump. */}
      <DialogContent className="top-[4dvh] flex max-h-[92dvh] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:top-[6dvh] sm:max-h-[88dvh] sm:max-w-[35rem]">
        <DialogHeader className="px-5 pt-4 pb-1.5 sm:px-6 sm:pt-5">
          <DialogTitle className="text-xl font-semibold tracking-tight">
            Settings
          </DialogTitle>
          <DialogDescription className="sr-only">
            Pair OBS, manage your devices, and pick a theme.
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={tab}
          onValueChange={(value: SettingsTab) => onTab(value)}
          className="min-h-0 gap-0"
        >
          <TabsList
            variant="line"
            aria-label="Settings"
            className="w-full shrink-0 justify-start gap-4 border-b px-5 group-data-horizontal/tabs:h-11 sm:gap-6 sm:px-6 [&_button]:flex-none [&_button]:px-0.5 [&_button]:text-sm [&_button]:after:bg-primary"
          >
            <TabsTrigger value="obs">OBS</TabsTrigger>
            <TabsTrigger value="account">Account</TabsTrigger>
            <TabsTrigger value="appearance">Appearance</TabsTrigger>
          </TabsList>
          <div
            key={tab}
            className="overflow-y-auto overscroll-contain p-5 motion-safe:animate-in motion-safe:duration-150 motion-safe:fade-in sm:p-6"
          >
            <TabsContent value="obs">
              <ObsSteps />
            </TabsContent>
            <TabsContent value="account">
              <AccountSettings />
            </TabsContent>
            <TabsContent value="appearance">
              <AppearanceSettings />
            </TabsContent>
          </div>
        </Tabs>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-muted/30 px-5 py-3 text-[13px] sm:px-6">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={account?.email}>
              {account?.email}
            </p>
            <InfoLinks newTab className="gap-x-3 max-sm:text-xs" />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            Sign out
          </Button>
        </div>
        {signOut.error && (
          <p
            role="alert"
            className="bg-muted/30 px-5 pb-3 text-[13px] wrap-anywhere text-destructive sm:px-6"
          >
            {signOut.error.message}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}

function AccountSettings() {
  const { data: account, error, isPending } = useMe()
  const qc = useQueryClient()

  const remove = useMutation({
    mutationFn: api.removeDevice,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  })

  if (isPending) return <Skeleton className="h-16 w-full" />

  if (error) return <p role="alert">{error.message}</p>

  return (
    <section className="text-[13px]/5 wrap-anywhere">
      <h3 className="text-sm font-semibold">Your library</h3>
      <p className="mt-1 text-muted-foreground">
        OBS requests unlisted uploads to YouTube. Anyone with the link can watch
        an unlisted video. YouTube may make it private instead. Check YouTube
        Studio for current visibility.
      </p>
      <p className="mt-2 text-muted-foreground">
        Better Clips doesn’t sync your channel. Copies saved from FilmCraft are
        private in Better Clips.
      </p>
      <h3 className="mt-5 border-t pt-4 text-sm font-semibold">
        Paired OBS devices
      </h3>
      <p className="mt-1 text-muted-foreground">
        {account.devices.length
          ? "Removing a device stops it from adding replays to this library. It doesn’t remove videos from YouTube."
          : "No devices paired. Open the OBS tab to set up your first replay."}
      </p>
      {account.devices.map(({ id, lastSeen }) => (
        <div
          key={id}
          className="flex items-center gap-3 border-b py-3 last:border-0 last:pb-0"
        >
          <DesktopIcon className="size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            OBS · <span className="font-mono text-xs">{id.slice(0, 8)}</span>
            <p className="text-muted-foreground tabular-nums">
              {lastSeen
                ? `Last seen ${new Date(lastSeen).toLocaleString()}`
                : "Last seen unknown"}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Remove OBS ${id.slice(0, 8)}`}
            disabled={remove.isPending}
            onClick={() => remove.mutate(id)}
          >
            {remove.isPending && remove.variables === id
              ? "Removing…"
              : "Remove"}
          </Button>
        </div>
      ))}
      {remove.error && (
        <p role="alert" className="text-destructive">
          {remove.error.message}
        </p>
      )}
    </section>
  )
}

const THEME_OPTIONS = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: DesktopIcon },
] as const

function AppearanceSettings() {
  const { theme, setTheme } = useTheme()
  const id = React.useId()
  const clockId = React.useId()
  const clock = useClock()

  return (
    <div className="grid gap-6">
      <div className="grid gap-3">
        <div className="grid gap-1">
          <span id={id} className="text-sm font-semibold">
            Theme
          </span>
          <span className="text-[13px]/5 text-muted-foreground">
            System follows your device’s appearance.
          </span>
        </div>
        <Segmented
          labelledBy={id}
          options={[...THEME_OPTIONS]}
          value={theme}
          onChange={setTheme}
        />
      </div>
      <div className="grid gap-3">
        <div className="grid gap-1">
          <span id={clockId} className="text-sm font-semibold">
            Time format
          </span>
          <span className="text-[13px]/5 text-muted-foreground">
            Example clip time:{" "}
            <strong className="font-medium text-foreground tabular-nums">
              {formatClock("15:22", clock)}
            </strong>
          </span>
        </div>
        <Segmented
          labelledBy={clockId}
          options={[
            { value: "24h", label: "24-hour" },
            { value: "12h", label: "12-hour" },
          ]}
          value={clock}
          onChange={setClock}
        />
      </div>
    </div>
  )
}
