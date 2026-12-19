import { cn } from "cn"

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <img src="/favicon.svg" alt="" className="size-6" />
      <span className="font-display text-[18px] leading-none font-bold tracking-[-0.045em]">
        Better Clips
      </span>
    </span>
  )
}
