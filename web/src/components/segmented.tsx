import type { ElementType } from "react"
import { cn } from "cn"

/* A row of buttons, one of them chosen, read out as a radio group. */
export function Segmented<T extends string | number | null>({
  labelledBy,
  options,
  value,
  onChange,
}: {
  labelledBy: string
  options: {
    value: T
    label: string
    title?: string
    icon?: ElementType
  }[]
  value: T | undefined
  onChange: (value: T) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      className="flex w-full rounded-xl border bg-muted/70 p-1"
    >
      {options.map((option) => {
        const checked = option.value === value
        const Icon = option.icon

        return (
          <label
            key={String(option.value)}
            title={option.title}
            className={cn(
              "relative flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[13px] font-medium text-muted-foreground tabular-nums transition-[color,background-color,box-shadow] hover:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring",
              checked &&
                "bg-popover text-foreground shadow-sm ring-1 ring-foreground/10"
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={labelledBy}
              checked={checked}
              onChange={() => onChange(option.value)}
            />
            {Icon && <Icon className="size-3.5" />}
            {option.label}
          </label>
        )
      })}
    </div>
  )
}
