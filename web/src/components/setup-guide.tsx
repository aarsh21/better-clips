import * as React from "react"
import {
  AppleLogoIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  DownloadSimpleIcon,
  LinuxLogoIcon,
  WindowsLogoIcon,
} from "@phosphor-icons/react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { APP_PATH } from "@/lib/view"

const release = "0.7.0"
const published = import.meta.env.VITE_PLUGIN_RELEASE === release
const releases = "https://github.com/aarsh21/better-clips/releases"

const systems = {
  Windows: {
    icon: WindowsLogoIcon,
    file: "windows-x64.zip",
    requires: "Windows 10 or 11 · 64-bit",
    instructions: (
      <>
        Right-click the ZIP and choose <b>Extract All</b>. Open a second File
        Explorer window. Paste{" "}
        <code className="select-all">%ProgramData%\obs-studio\plugins</code>{" "}
        into its address bar and press Enter. Create the plugins folder if it’s
        missing. Copy the extracted <b>better-clips</b> folder into plugins.
      </>
    ),
  },
  macOS: {
    icon: AppleLogoIcon,
    file: "macos-universal.pkg",
    requires: "macOS 12 or newer · Apple silicon or Intel",
    instructions: (
      <>
        Open the downloaded <b>.pkg</b> file and follow the installer. Choose
        your own user account if it asks where to install.
      </>
    ),
  },
  Linux: {
    icon: LinuxLogoIcon,
    file: "x86_64-linux-gnu.deb",
    requires: "64-bit x86 · Flatpak OBS isn’t supported",
    instructions: (
      <>
        On Ubuntu or Debian, open the <b>.deb</b> file with your software
        installer and choose <b>Install</b>. On other distributions, use the
        terminal option below.
      </>
    ),
  },
}

type System = keyof typeof systems

function defaultSystem(): System {
  const ua = navigator.userAgent

  if (/Android|iPhone|iPad/.test(ua)) return "Windows"

  if (/Mac/.test(ua)) return "macOS"

  return /Linux|X11/.test(ua) ? "Linux" : "Windows"
}

function Command({ os }: { os: System }) {
  const [copied, setCopied] = React.useState(false)
  const shell = os === "Windows" ? "PowerShell" : "Terminal"

  const command =
    os === "Windows"
      ? "irm https://raw.githubusercontent.com/aarsh21/better-clips/main/install.ps1 | iex"
      : "curl -fsSL https://raw.githubusercontent.com/aarsh21/better-clips/main/install.sh | sh"

  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      toast.error("Select the command and copy it manually.")
    }
  }

  return (
    <details className="text-[13px]">
      <summary className="w-fit cursor-pointer hover:text-foreground">
        Install with {shell} instead
      </summary>
      <div className="mt-2 rounded-lg border bg-background p-3">
        <p>
          With OBS closed, run this in {shell} to download and install the
          latest release.
        </p>
        <code className="my-3 block text-xs leading-5 break-all text-foreground select-all">
          {command}
        </code>
        <Button size="sm" variant="outline" onClick={copy} aria-live="polite">
          {copied ? (
            <>
              <CheckIcon /> Copied
            </>
          ) : (
            <>
              <CopyIcon /> Copy command
            </>
          )}
        </Button>
      </div>
    </details>
  )
}

function Install({
  os,
  choose,
}: {
  os: System
  choose: (system: System) => void
}) {
  const { requires, file, instructions } = systems[os]

  return (
    <>
      <p>
        Use the computer you play on. Install{" "}
        <a
          href="https://obsproject.com/download"
          target="_blank"
          rel="noreferrer"
          className="text-primary underline underline-offset-4"
        >
          OBS Studio
        </a>{" "}
        first if needed, then close OBS.
      </p>
      <div
        className="flex flex-wrap gap-1.5"
        role="group"
        aria-label="Your computer"
      >
        {(["Windows", "macOS", "Linux"] as const).map((name) => {
          const Icon = systems[name].icon

          return (
            <Button
              key={name}
              size="sm"
              variant="outline"
              aria-pressed={os === name}
              onClick={() => choose(name)}
              className="h-11 flex-1 text-sm text-muted-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-primary max-[400px]:flex-col max-[400px]:gap-1 max-[400px]:text-xs max-sm:px-2"
            >
              <Icon weight="fill" />
              {name}
            </Button>
          )
        })}
      </div>
      {!published ? (
        <div className="rounded-lg border bg-background p-4">
          <p>
            <b>
              Plugin v{release} for {os} isn’t available yet.
            </b>{" "}
            Older versions don’t support this pairing process.
          </p>
          <a
            href={`${APP_PATH}?edit=new`}
            className="mt-3 inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            Try the editor without OBS <ArrowRightIcon />
          </a>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <a
              className={buttonVariants({
                size: "lg",
                className: "h-auto min-h-11 max-w-full whitespace-normal",
              })}
              href={`${releases}/download/${release}/better-clips-${release}-${file}`}
            >
              <DownloadSimpleIcon />
              Download for {os}
            </a>
            <div className="text-xs/5">
              {requires}
              <br />
              <a
                className="hover:text-foreground hover:underline"
                href={`${releases}/tag/${release}`}
                target="_blank"
                rel="noreferrer"
              >
                Plugin v{release} · All downloads{" "}
                <ArrowUpRightIcon className="inline" />
              </a>
            </div>
          </div>
          <p>{instructions} Reopen OBS.</p>
          <Command key={os} os={os} />
        </>
      )}
    </>
  )
}

const steps = [
  "Install Better Clips",
  "Pair OBS with Better Clips",
  "Save your first clip",
]

function PairInstructions() {
  return (
    <>
      In OBS, open <b>Tools → Better Clips Settings</b> and click{" "}
      <b>Sign in with Google</b>. Choose the account for your YouTube channel
      and allow uploads from this OBS device. Back in OBS, answer{" "}
      <b>Made for kids?</b> for your replays and click <b>Save</b>.
    </>
  )
}

function ObsStep({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <li className="flex gap-3 [counter-increment:step] before:grid before:size-6 before:shrink-0 before:place-items-center before:rounded-full before:bg-muted before:text-xs before:font-medium before:text-foreground before:content-[counter(step)]">
      <div>
        <h3 className="mb-1 font-semibold text-foreground">{title}</h3>
        {children}
      </div>
    </li>
  )
}

export function ObsSteps() {
  return (
    <ol className="flex flex-col gap-5 text-left text-sm/5.5 text-muted-foreground [counter-reset:step] [&_b]:font-medium [&_b]:text-foreground">
      <ObsStep title="Install the OBS plugin">
        <a
          href="/#install"
          target="_blank"
          rel="noreferrer"
          className="text-primary underline-offset-4 hover:underline"
        >
          Open the setup guide
        </a>{" "}
        to check availability for your computer. Restart OBS after installing.
      </ObsStep>
      <ObsStep title="Pair OBS with Better Clips">
        <PairInstructions />
      </ObsStep>
      <ObsStep title="Save a replay">
        Click <b>Start Replay Buffer</b> in OBS. After a few seconds, press{" "}
        <b>Ctrl + Alt + R</b> to keep a local MP4 and upload to YouTube as
        <b> unlisted</b>. Anyone with the link can watch. Google may restrict
        the video to private. Check YouTube Studio before sharing.
      </ObsStep>
    </ol>
  )
}

export function SetupGuide() {
  const [step, setStep] = React.useState(0)
  const [os, setOs] = React.useState(defaultSystem)
  const panel = React.useRef<HTMLHeadingElement>(null)

  function showStep(index: number) {
    setStep(index)
    panel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView({ block: "nearest" })
  }

  return (
    <section
      id="install"
      className="grid min-w-0 scroll-mt-10 items-start gap-7 lg:grid-cols-[0.83fr_1.17fr] lg:gap-12 xl:gap-16"
    >
      <div>
        <h2 className="font-display text-4xl sm:text-5xl">
          Set up your first replay
        </h2>
        <p className="mt-4 max-w-sm text-lg text-pretty text-muted-foreground">
          OBS Studio is a free app that records your screen. Better Clips adds a
          replay button to it.
        </p>
        <ol className="mt-6 grid gap-1 sm:max-lg:grid-cols-3 lg:max-w-sm">
          {steps.map((name, i) => (
            <li key={name}>
              <button
                type="button"
                aria-current={step === i ? "step" : undefined}
                onClick={() => showStep(i)}
                className="group flex w-full items-center gap-3 rounded-xl p-3 text-left font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground aria-[current=step]:bg-muted aria-[current=step]:text-foreground"
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-full border border-input text-xs group-aria-[current=step]:border-transparent group-aria-[current=step]:bg-primary group-aria-[current=step]:text-primary-foreground">
                  {i + 1}
                </span>
                {name}
                <ArrowRightIcon className="ml-auto shrink-0 text-primary opacity-0 group-aria-[current=step]:opacity-100" />
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="min-w-0 rounded-2xl border bg-card p-5 shadow-xs sm:p-8">
        <h3
          ref={panel}
          tabIndex={-1}
          aria-live="polite"
          className="mb-4 scroll-mt-28 text-xl font-semibold tracking-tight outline-none"
        >
          <span className="sr-only">Step {step + 1} of 3: </span>
          {step === 0 ? "Choose your computer" : steps[step]}
        </h3>
        <div
          key={step}
          className="space-y-5 text-[15px]/6 wrap-anywhere text-muted-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-1 [&_b]:font-medium [&_b]:text-foreground"
        >
          {step === 0 && <Install os={os} choose={setOs} />}
          {step === 1 && (
            <>
              <p>
                <PairInstructions />
              </p>
              <p>
                Replays go to YouTube as <b>unlisted</b>. Anyone with the link
                can watch and pass it on. Google may limit uploads to private.
                Turn on <b>Review each clip before uploading</b> to decide which
                clips to send. Otherwise each save uploads automatically.
              </p>
              <p>
                Signing in on the web alone doesn’t grant upload access. To stop
                uploads from this computer, remove it in the app under{" "}
                <b>Settings → Account</b>.
              </p>
              <details>
                <summary className="w-fit cursor-pointer hover:text-foreground">
                  Can’t see Better Clips in Tools?
                </summary>
                <p className="mt-2">
                  Quit OBS completely and open it again. Check that you
                  installed the plugin for your computer and that you’re using
                  OBS 31, 32 or 33.
                </p>
              </details>
            </>
          )}
          {step === 2 && (
            <>
              <p>
                Make sure your game is visible in the OBS preview. If it’s
                blank, click <b>+</b> in <b>Sources</b> and add a window or game
                capture.
              </p>
              <p>
                In <b>Settings → Output</b>, enable the <b>Replay Buffer</b> and
                set the replay time to <b>30 seconds</b>. Click <b>OK</b>, then
                <b> Start Replay Buffer</b> to remember the last few seconds
                without saving a whole recording.
              </p>
              <p>
                Play for 30 seconds. Press <b>Ctrl + Alt + R</b> or click{" "}
                <b>Save Replay to YouTube</b> in the Better Clips panel. OBS
                keeps a local MP4. If you enabled review, choose{" "}
                <b>Upload unlisted</b> or <b>Keep local copy only</b>.
              </p>
              <p>
                Find the upload in your dashboard. Check its visibility in
                YouTube Studio before sharing. Choose <b>Edit in FilmCraft</b>{" "}
                to trim the replay. If it can’t load, select the MP4 from{" "}
                <b>File → Show Recordings</b> in OBS.
              </p>
              <details>
                <summary className="w-fit cursor-pointer hover:text-foreground">
                  Shortcut didn’t work?
                </summary>
                <p className="mt-2">
                  In OBS, go to <b>Settings → Hotkeys</b>. Find{" "}
                  <b>Save Replay to YouTube (Unlisted)</b>, choose an unused
                  shortcut and click <b>Apply</b>.
                </p>
              </details>
            </>
          )}
        </div>
        <div className="mt-6 flex justify-end border-t pt-4">
          {step < 2 ? (
            <Button
              onClick={() => showStep(step + 1)}
              variant="secondary"
              className="h-auto min-h-10 max-w-full whitespace-normal"
            >
              Next: {steps[step + 1]} <ArrowRightIcon />
            </Button>
          ) : (
            <a href={APP_PATH} className={buttonVariants()}>
              Open my dashboard <ArrowRightIcon />
            </a>
          )}
        </div>
      </div>
    </section>
  )
}
