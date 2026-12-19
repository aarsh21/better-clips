import * as React from "react"
import {
  ArrowUpRightIcon,
  DownloadSimpleIcon,
  LockSimpleIcon,
  MonitorPlayIcon,
  MoonIcon,
  ScissorsIcon,
  SunIcon,
} from "@phosphor-icons/react"
import { cn } from "cn"

import { Wordmark } from "@/components/brand"
import { ReplayDemo, SampleLibrary } from "@/components/replay-demo"
import { SetupGuide } from "@/components/setup-guide"
import { useTheme } from "@/components/theme-provider"
import { buttonVariants } from "@/components/ui/button-variants"
import { APP_PATH } from "@/lib/view"

const editor = `${APP_PATH}?edit=new`

function Nav() {
  const { setTheme } = useTheme()

  return (
    <header className="flex min-h-16 flex-wrap items-center gap-1 sm:min-h-20 sm:gap-5">
      <a href="/" aria-label="Better Clips home" className="mr-auto">
        <Wordmark />
      </a>
      <nav
        aria-label="Main"
        className="hidden items-center gap-7 text-[15px] font-medium text-muted-foreground md:flex [&_a]:transition-colors [&_a:hover]:text-foreground"
      >
        <a href="#install">Setup guide</a>
        <a href="#library">Sample library</a>
        <a href="/faq">FAQ</a>
      </nav>
      <button
        type="button"
        aria-label="Switch between light and dark"
        onClick={() =>
          setTheme(
            document.documentElement.classList.contains("dark")
              ? "light"
              : "dark"
          )
        }
        className={cn(
          buttonVariants({ variant: "ghost", size: "icon" }),
          "text-muted-foreground"
        )}
      >
        <SunIcon className="hidden size-5 dark:block" />
        <MoonIcon className="size-5 dark:hidden" />
      </button>
      <a
        href={APP_PATH}
        className={cn(
          buttonVariants({ variant: "outline" }),
          "text-sm max-sm:px-2.5"
        )}
      >
        Open app <ArrowUpRightIcon />
      </a>
    </header>
  )
}

function EditingExample() {
  const [vertical, setVertical] = React.useState(true)

  return (
    <section className="grid items-center gap-8 lg:grid-cols-[1.25fr_1fr] lg:gap-20">
      <div className="lg:order-last">
        <h2 className="font-display text-4xl sm:text-5xl">
          Turn a replay into a Short.
        </h2>
        <p className="mt-4 max-w-md text-lg text-pretty text-muted-foreground">
          Try the crop on this sample. Trim the replay and add text in Quick
          edit, or open the full FilmCraft timeline. No sign-in needed.
        </p>
        <div
          role="group"
          aria-label="Sample crop"
          className="mt-6 flex w-fit gap-1 rounded-xl border bg-muted p-1"
        >
          {[false, true].map((tall) => (
            <button
              key={String(tall)}
              type="button"
              aria-pressed={vertical === tall}
              onClick={() => setVertical(tall)}
              className="flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
            >
              <span
                className={cn(
                  "rounded-[2px] border-[1.5px]",
                  tall ? "h-4 w-2.5" : "h-2.5 w-4"
                )}
              />
              {tall ? "Shorts · 9:16" : "Wide · 16:9"}
            </button>
          ))}
        </div>
        <a
          href={editor}
          className={cn(
            buttonVariants({ variant: "link" }),
            "mt-5 px-0 text-base"
          )}
        >
          Open the editor <ArrowUpRightIcon />
        </a>
      </div>
      <div className="relative aspect-video overflow-hidden rounded-2xl">
        <img
          src="/home/coast.webp"
          alt="A blue race car on a palm-lined highway at sunset"
          className="size-full"
        />
        <div
          className={cn(
            "absolute inset-y-0 left-1/2 -translate-x-1/2 ring-2 ring-white/90 transition-[width,box-shadow] duration-300 ease-out ring-inset",
            vertical
              ? "w-[31.640625%] shadow-[0_0_0_100vw_#08090bba]"
              : "w-full rounded-2xl"
          )}
        />
      </div>
    </section>
  )
}

function SavingEdits() {
  return (
    <section className="grid gap-8 lg:grid-cols-2 lg:gap-20">
      <div>
        <h2 className="font-display text-4xl sm:text-5xl">
          Save your finished edit.
        </h2>
        <p className="mt-4 max-w-md text-lg text-pretty text-muted-foreground">
          Better Clips never uploads your edits to YouTube. To publish a cut,
          upload the finished MP4 yourself in{" "}
          <a
            href="https://studio.youtube.com/"
            className="font-medium text-primary hover:underline"
          >
            YouTube Studio
          </a>
          .
        </p>
      </div>
      <dl className="grid gap-6 text-pretty">
        <div>
          <dt className="flex items-center gap-3 text-xl font-semibold">
            <LockSimpleIcon className="size-6 text-primary" />
            Signed in: device and library
          </dt>
          <dd className="mt-2 ml-9 text-base/7 text-muted-foreground">
            Choose “Save to device and library” to download the MP4 and keep a
            private copy. Only finished edits use library space, up to 512 MiB
            each and 5 GiB per account.
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-3 text-xl font-semibold">
            <DownloadSimpleIcon className="size-6 text-primary" />
            Guest: device only
          </dt>
          <dd className="mt-2 ml-9 text-base/7 text-muted-foreground">
            Choose “Save MP4” to download your edit without signing in. Your
            original stays unchanged.
          </dd>
        </div>
      </dl>
    </section>
  )
}

export function Home() {
  const [saved, setSaved] = React.useState(false)

  React.useEffect(() => {
    document.title =
      "Better Clips · Save OBS replays and edit MP4s in your browser"
    document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [])

  return (
    <div className="mx-auto max-w-[1320px] px-[min(1.25rem,6vw)] wrap-anywhere sm:px-10 lg:px-14 max-[20rem]:[&_a]:whitespace-normal max-[20rem]:[&_button]:whitespace-normal">
      <Nav />
      <main>
        <section className="grid grid-cols-1 items-center gap-6 pt-9 pb-8 sm:pt-14 sm:pb-12 md:grid-cols-[1.2fr_1fr] lg:py-[clamp(1.5rem,30vh-13rem,3.75rem)]">
          <h1 className="font-display text-[min(14vw,5rem)] leading-[0.96] tracking-[-0.045em] md:text-[clamp(3.65rem,7.2vw,6.25rem)]">
            Save the last
            <br />
            30 seconds<span className="text-primary">.</span>
          </h1>
          <div className="max-w-[26rem] md:justify-self-end">
            <p className="text-[17px] leading-snug text-pretty text-muted-foreground sm:text-xl">
              One shortcut saves an MP4 on your computer and uploads your OBS
              replay to YouTube as unlisted. Anyone with the link can watch.
            </p>
            <div className="mt-5 flex flex-wrap gap-2.5 sm:mt-6">
              <a
                href="#install"
                className={cn(
                  buttonVariants({ size: "lg" }),
                  "text-[15px] motion-safe:hover:scale-[1.025] motion-safe:active:duration-100 max-sm:px-3"
                )}
              >
                <DownloadSimpleIcon weight="bold" /> Set up OBS
              </a>
              <a
                href={editor}
                className={cn(
                  buttonVariants({ size: "lg", variant: "outline" }),
                  "text-[15px] max-sm:px-3"
                )}
              >
                <ScissorsIcon /> Edit a video
              </a>
            </div>
          </div>
        </section>
        <ReplayDemo saved={saved} onSave={setSaved} />
        <div className="my-20 grid grid-cols-1 gap-20 sm:my-28 sm:gap-32">
          <SetupGuide />
          <SampleLibrary key={String(saved)} saved={saved} />
          <EditingExample />
          <SavingEdits />
          <section className="grid gap-4 border-y py-10 lg:grid-cols-2 lg:gap-20">
            <h2 className="font-display text-3xl sm:text-4xl">
              Can’t find your upload?
            </h2>
            <div className="text-base/7 text-muted-foreground">
              <p>
                Check the Better Clips panel in OBS, then YouTube Studio. Google
                may restrict uploads to private. Your MP4 stays on your computer
                even if the upload fails. Open{" "}
                <strong className="font-medium text-foreground">
                  File → Show Recordings
                </strong>{" "}
                in OBS to find it.
              </p>
              <a
                className="mt-3 inline-block font-medium text-primary hover:underline"
                href="/faq"
              >
                More help with OBS and your library
              </a>
            </div>
          </section>
          <section className="flex flex-wrap items-center justify-between gap-6">
            <div>
              <h2 className="font-display text-4xl sm:text-5xl">
                Already have a clip?
              </h2>
              <p className="mt-3 text-lg text-muted-foreground">
                Start with the sample or an MP4 up to 512 MiB. No OBS setup
                needed.
              </p>
            </div>
            <a href={editor} className={buttonVariants({ size: "lg" })}>
              <MonitorPlayIcon /> Try the editor
            </a>
          </section>
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-6 border-t py-10">
        <Wordmark />
        <nav
          aria-label="Footer"
          className="flex flex-wrap gap-x-6 gap-y-3 text-sm text-muted-foreground [&_a]:transition-colors [&_a:hover]:text-foreground"
        >
          <a href={APP_PATH}>Open the app</a>
          <a href="/faq">FAQ</a>
          <a href="/privacy">Privacy policy</a>
          <a href="/terms">Terms</a>
          <a href="https://github.com/aarsh21/better-clips">GitHub</a>
        </nav>
      </footer>
    </div>
  )
}
