import {
  CaretDownIcon,
  RowsIcon,
  SortAscendingIcon,
  SquaresFourIcon,
} from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SORTS, type Sort } from "@/lib/view"

const layoutButton =
  "grid h-8 w-9 place-items-center rounded-md transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-xs aria-pressed:ring-1 aria-pressed:ring-border sm:h-7 sm:w-8"

export function ClipToolbar({
  sort,
  onSort,
  list,
  onLayout,
}: {
  sort: Sort
  onSort: (sort: Sort) => void
  list: boolean
  onLayout: (list: boolean) => void
}) {
  const current = SORTS.find((s) => s.value === sort)?.label

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Sort by: ${current}`}
              className="px-2 text-foreground/80 hover:text-foreground max-sm:h-9"
            />
          }
        >
          <SortAscendingIcon className="size-4 text-muted-foreground" />
          <span className="hidden sm:inline">{current}</span>
          <span className="sm:hidden">Sort</span>
          <CaretDownIcon className="hidden size-3 text-muted-foreground sm:block" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuRadioGroup
            value={sort}
            onValueChange={(value) => {
              const choice = SORTS.find((s) => s.value === value)

              if (choice) onSort(choice.value)
            }}
          >
            {SORTS.map((s) => (
              <DropdownMenuRadioItem key={s.value} value={s.value}>
                {s.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <div
        role="group"
        aria-label="Library layout"
        data-list={list}
        className="flex rounded-lg bg-muted p-0.5 text-muted-foreground"
      >
        <button
          aria-label="Grid view"
          title="Grid view"
          aria-pressed={!list}
          onClick={() => onLayout(false)}
          className={layoutButton}
        >
          <SquaresFourIcon weight={list ? "regular" : "fill"} />
        </button>
        <button
          aria-label="List view"
          title="List view"
          aria-pressed={list}
          onClick={() => onLayout(true)}
          className={layoutButton}
        >
          <RowsIcon weight={list ? "fill" : "regular"} />
        </button>
      </div>
    </div>
  )
}
