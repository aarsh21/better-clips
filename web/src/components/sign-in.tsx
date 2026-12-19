import { cn } from "cn"
import { ScissorsIcon } from "@phosphor-icons/react"

import { Wordmark } from "@/components/brand"
import { buttonVariants } from "@/components/ui/button-variants"
import { loginUrl } from "@/lib/api"

/* A narrow column with the wordmark, for screens shown before the app. */
export function AuthShell({
  children,
  wide = false,
}: {
  children: React.ReactNode
  wide?: boolean
}) {
  return (
    <div className="grid min-h-svh place-items-center px-6 py-10">
      <main
        className={cn(
          "w-full min-w-0 text-center motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in",
          wide ? "max-w-md" : "max-w-[22rem]"
        )}
      >
        <a
          href="/"
          aria-label="Better Clips home"
          className="mx-auto mb-9 block w-fit rounded-md"
        >
          <Wordmark />
        </a>
        {children}
        <InfoLinks className="mt-12 justify-center" />
      </main>
    </div>
  )
}

/* The FAQ, the privacy policy and the terms, which open without signing in. */
export function InfoLinks({
  className,
  newTab = false,
}: {
  className?: string
  newTab?: boolean
}) {
  const link = newTab ? { target: "_blank", rel: "noreferrer" } : {}

  return (
    <p
      className={cn(
        "flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground [&_a]:inline-flex [&_a]:min-h-6 [&_a]:items-center [&_a]:transition-colors [&_a:hover]:text-foreground",
        className
      )}
    >
      <a href="/faq" {...link}>
        FAQ
      </a>
      <a href="/privacy" {...link}>
        Privacy policy
      </a>
      <a href="/terms" {...link}>
        Terms
      </a>
    </p>
  )
}

export function AuthTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="mb-2.5 font-display text-3xl">{children}</h1>
}

/* Google's "G" mark, unaltered, as its sign-in branding guidelines ask. */
function GoogleG() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden className="size-[18px]">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}

/* Shown instead of the app until you sign in. */
export function SignIn() {
  return (
    <AuthShell>
      <AuthTitle>Sign in</AuthTitle>
      <p className="mb-7 text-[15px]/6 text-balance text-muted-foreground">
        Use the same Google account you paired with OBS to find your YouTube
        replays and private edits. Signing in here doesn’t sync your channel.
      </p>
      <a
        href={loginUrl}
        className="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border border-[#747775] bg-white px-3 font-['Roboto',sans-serif] text-sm font-medium text-[#1f1f1f] transition-colors hover:bg-[#f2f2f2] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:border-[#8e918f] dark:bg-[#131314] dark:text-[#e3e3e3] dark:hover:bg-[#1f1f20]"
      >
        <GoogleG />
        Sign in with Google
      </a>
      <div className="mt-7 border-t pt-6">
        <p className="text-sm text-muted-foreground">
          Just trimming a video or saving an MP4?
        </p>
        <a
          href="/apps/?edit=new"
          className={cn(
            buttonVariants({ variant: "ghost" }),
            "mt-1 h-10 gap-2 text-sm font-semibold"
          )}
        >
          <ScissorsIcon className="text-primary" />
          Edit without signing in
        </a>
      </div>
    </AuthShell>
  )
}
