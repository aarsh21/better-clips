import * as React from "react"
import {
  CaretLeftIcon,
  CaretRightIcon,
  PencilSimpleIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { Clip } from "@/lib/api"
import type { ClipNav } from "@/lib/clip-actions"

/* The title, which you click (or press E) to rename, a line about the clip,
 * and the previous, next and close buttons. */
export function ViewerHeader({
  clip,
  meta,
  name,
  nav,
  saving,
  renaming,
  onStartRename,
  onRenamed,
}: {
  clip: Clip
  meta: string
  /** What renaming starts from. */
  name: string
  nav: ClipNav
  saving: boolean
  renaming: boolean
  onStartRename: () => void
  onRenamed: (name: string | null) => void
}) {
  const original = clip.videoId !== null
  const renameLabel = original ? "Rename in library" : "Rename"

  return (
    <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 border-b py-2 pr-2 pl-3 sm:py-3.5 sm:pr-3 sm:pl-5">
      {renaming ? (
        <>
          <DialogTitle className="sr-only">{clip.title}</DialogTitle>
          <RenameInput initial={name} onDone={onRenamed} />
        </>
      ) : (
        <DialogTitle
          render={<button type="button" disabled={saving} />}
          onClick={onStartRename}
          className="group flex w-fit max-w-full items-center gap-2 rounded-sm text-left text-base/6 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-lg/6"
          title={`${renameLabel} (E)`}
        >
          <span className="truncate" title={clip.title}>
            {clip.title}
          </span>
          <span
            aria-hidden
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-muted-foreground transition-colors group-hover:bg-muted group-hover:text-foreground"
          >
            <PencilSimpleIcon className="size-3.5" />
            <span className="hidden sm:inline">
              {saving ? "Saving…" : renameLabel}
            </span>
          </span>
        </DialogTitle>
      )}
      <span
        className="col-span-2 truncate text-[13px]/5 text-muted-foreground tabular-nums sm:col-span-1"
        title={meta}
      >
        {renaming
          ? original
            ? "Enter to rename here only · Esc to cancel"
            : "Enter to save · Esc to cancel"
          : meta}
      </span>
      <div className="col-start-2 row-start-1 flex items-center sm:row-span-2 sm:row-start-1">
        <IconButton
          label="Previous"
          kbd="↑"
          disabled={!nav.hasPrev}
          onClick={() => nav.onNavigate(clip, -1)}
        >
          <CaretLeftIcon />
        </IconButton>
        <IconButton
          label="Next"
          kbd="↓"
          disabled={!nav.hasNext}
          onClick={() => nav.onNavigate(clip, 1)}
        >
          <CaretRightIcon />
        </IconButton>
        <span className="mx-1 h-4 w-px bg-border sm:mx-2" />
        <IconButton label="Close" kbd="Esc" onClick={nav.onClose}>
          <XIcon />
        </IconButton>
      </div>
    </div>
  )
}

function RenameInput({
  initial,
  onDone,
}: {
  initial: string
  onDone: (name: string | null) => void
}) {
  const [value, setValue] = React.useState(initial)
  const input = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  return (
    <input
      ref={input}
      aria-label="Clip name"
      value={value}
      maxLength={100}
      placeholder="Name this clip"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(value)

        if (e.key === "Escape") {
          e.stopPropagation()
          onDone(null)
        }
      }}
      className="h-6 w-full max-w-lg border-b border-primary bg-transparent text-base font-semibold outline-none sm:text-lg"
    />
  )
}

export function DeleteButton({
  original,
  ...props
}: React.ComponentProps<typeof Button> & { original: boolean }) {
  const label = original ? "Remove from library" : "Delete"

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive max-sm:h-9 max-sm:px-2 lg:w-full lg:justify-start"
            {...props}
          />
        }
      >
        <TrashIcon /> {label}
      </TooltipTrigger>
      <TooltipContent>
        {label} <Kbd>Del</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}

export function DeleteClipDialog({
  clip,
  onClose,
  onConfirm,
}: {
  clip: Clip | null
  onClose: () => void
  onConfirm: (clip: Clip) => void
}) {
  const [last, setLast] = React.useState(clip)

  if (clip && clip !== last) setLast(clip)
  const shown = clip ?? last
  const original = !!shown?.videoId

  return (
    <AlertDialog open={!!clip} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="max-h-[92dvh] overflow-y-auto wrap-anywhere">
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="text-base font-semibold [font-stretch:normal]">
            {original
              ? "Remove this clip from your library?"
              : "Delete this clip from Better Clips?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {original
              ? `This removes “${shown?.title}” from Better Clips only. The video and its link stay on YouTube.`
              : `This permanently deletes “${shown?.title}” from your library. Any copies on your computer stay there.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              onClose()

              if (clip) onConfirm(clip)
            }}
          >
            {original ? "Remove from library" : "Delete from Better Clips"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function IconButton({
  label,
  kbd,
  children,
  ...props
}: React.ComponentProps<typeof Button> & { label: string; kbd: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>
        {label} <Kbd>{kbd}</Kbd>
      </TooltipContent>
    </Tooltip>
  )
}
