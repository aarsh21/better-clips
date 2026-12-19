import * as React from "react"

import { Wordmark } from "@/components/brand"
import { buttonVariants } from "@/components/ui/button-variants"
import { APP_PATH } from "@/lib/view"

const REPO = "https://github.com/aarsh21/better-clips"
const ISSUES = `${REPO}/issues`
const STUDIO = "https://studio.youtube.com/"
const GOOGLE_PERMISSIONS = "https://myaccount.google.com/permissions"
const YOUTUBE_TERMS = "https://www.youtube.com/t/terms"
const GOOGLE_PRIVACY = "https://policies.google.com/privacy"

const USER_DATA_POLICY =
  "https://developers.google.com/terms/api-services-user-data-policy"

/* A link out of the page, or to another of its pages. */
function Link({ href, children }: { href: string; children: React.ReactNode }) {
  const external = href.startsWith("http")

  return (
    <a
      href={href}
      {...(external && { target: "_blank", rel: "noreferrer" })}
      className="font-medium text-foreground underline decoration-muted-foreground/50 underline-offset-4 transition-colors hover:text-primary hover:decoration-current"
    >
      {children}
    </a>
  )
}

type SectionProps = { title: string; children: React.ReactNode }

const sectionId = (title: string) => title.toLowerCase().replaceAll(" ", "-")

/* Public help and policies, with links to each section and back to the app. */
function InfoShell({
  current,
  title,
  intro,
  children,
}: {
  current: "/faq" | "/privacy" | "/terms"
  title: string
  intro: React.ReactNode
  children: React.ReactElement<SectionProps>[]
}) {
  const pages = [
    { href: "/faq", label: "FAQ" },
    { href: "/privacy", label: "Privacy" },
    { href: "/terms", label: "Terms" },
  ]

  React.useEffect(() => {
    document.title = `${title} · Better Clips`
    document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [title])

  return (
    <div className="min-h-svh">
      <header className="top-0 z-30 border-b bg-background/95 sm:sticky">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 px-5 pt-4 sm:h-16 sm:gap-x-7 sm:px-8 sm:pt-0">
          <a href="/" aria-label="Better Clips home">
            <Wordmark />
          </a>
          <nav
            aria-label="Pages"
            className="ml-auto flex items-center gap-6 text-sm font-medium max-sm:order-last max-sm:mt-2 max-sm:w-full"
          >
            {pages.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                aria-current={href === current ? "page" : undefined}
                className="-mb-px flex h-11 items-center border-b-2 border-transparent text-muted-foreground transition-colors hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground sm:h-16"
              >
                {label}
              </a>
            ))}
          </nav>
          <a
            href={APP_PATH}
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "max-sm:ml-auto",
            })}
          >
            Open the app
          </a>
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-y-8 px-5 pt-9 pb-16 wrap-anywhere sm:px-8 sm:pt-16 lg:max-w-5xl lg:grid-cols-[minmax(0,1fr)_13rem] lg:gap-x-20 lg:gap-y-12">
        <div>
          <h1 className="font-display text-4xl sm:text-[44px]">{title}</h1>
          <div className="mt-4 text-base/7 text-pretty text-muted-foreground [&_p+p]:mt-3 [&_p+p]:text-sm">
            {intro}
          </div>
        </div>
        <nav
          aria-label="On this page"
          className="self-start text-sm lg:sticky lg:top-28 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:pt-2"
        >
          <p className="mb-2 font-semibold">On this page</p>
          <div className="flex flex-wrap gap-x-5 lg:flex-col">
            {children.map(({ props: { title: section } }) => (
              <a
                key={section}
                href={`${current}#${sectionId(section)}`}
                className="py-1.5 text-muted-foreground transition-colors hover:text-foreground max-lg:underline max-lg:decoration-muted-foreground/50 max-lg:underline-offset-4"
              >
                {section}
              </a>
            ))}
          </div>
        </nav>
        <div className="flex flex-col gap-12 sm:gap-14">
          {children}
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t pt-6 text-sm">
            <a
              className="font-medium underline-offset-4 hover:underline"
              href="/#install"
            >
              Install the plugin
            </a>
            <a href={APP_PATH} className={buttonVariants({ size: "sm" })}>
              Open the app
            </a>
          </footer>
        </div>
      </main>
    </div>
  )
}

function Section({ title, children }: SectionProps) {
  return (
    <section
      id={sectionId(title)}
      className="flex scroll-mt-6 flex-col gap-6 sm:scroll-mt-24"
    >
      <h2 className="border-b pb-3 text-2xl font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  )
}

/* One question and its answer. */
function Q({ q, children }: { q: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-[17px]/6 font-semibold tracking-[-0.015em]">{q}</h3>
      <div className="flex flex-col gap-3 text-[15px]/6.5 text-pretty text-muted-foreground sm:text-base/7 [&_b]:font-medium [&_b]:text-foreground [&_li]:pl-1 [&_li]:marker:text-muted-foreground/70 [&_ul]:flex [&_ul]:list-disc [&_ul]:flex-col [&_ul]:gap-2 [&_ul]:pl-5">
        {children}
      </div>
    </div>
  )
}

export function Faq() {
  return (
    <InfoShell
      current="/faq"
      title="Questions"
      intro={
        <>
          New to Better Clips? Follow the{" "}
          <Link href="/#install">setup guide</Link> to save your first replay in
          OBS. For details about your data, read the{" "}
          <Link href="/privacy">privacy policy</Link>.
        </>
      }
    >
      <Section title="Getting started">
        <Q q="Do I need a YouTube channel?">
          <p>
            Only for OBS uploads. Signing in on the web uses your Google account
            ID and email address. It doesn’t give Better Clips access to your
            channel. You can also{" "}
            <Link href={`${APP_PATH}?edit=new`}>edit a sample or MP4</Link> as a
            guest.
          </p>
        </Q>
        <Q q="How do I connect OBS?">
          <p>
            Open <b>Tools → Better Clips Settings</b> in OBS and start pairing.
            Choose the Google account for your YouTube channel in the browser.
            Pairing asks for one extra permission, <b>youtube.upload</b>, so
            Better Clips can upload replays for this device. It doesn’t use that
            permission to publish edits or sync your channel.
          </p>
          <p>
            Return to OBS, check the audience for your replays and click
            <b> Save</b>. If you’re upgrading from an older plugin, pair again
            on each computer.
          </p>
        </Q>
        <Q q="How do I stop uploads?">
          <p>
            In <b>Tools → Better Clips Settings</b>, choose{" "}
            <b>Unpair this OBS</b>. If you don’t have the computer, open{" "}
            <b>Settings → Account</b> in the web app and remove the device. To
            revoke Better Clips’ access across devices, visit{" "}
            <Link href={GOOGLE_PERMISSIONS}>your Google Account</Link>. Signing
            out of the website alone doesn’t unpair OBS.
          </p>
        </Q>
      </Section>

      <Section title="Where clips go">
        <Q q="Where can I find a replay?">
          <p>
            In OBS, choose <b>File → Show Recordings</b> to find the MP4 on your
            computer. The upload goes to YouTube. Sign in to{" "}
            <Link href={APP_PATH}>your dashboard</Link> with the same Google
            account to find the link. Better Clips lists uploads reported by
            OBS, not every video on your channel.
          </p>
        </Q>
        <Q q="Who can watch my OBS replays?">
          <p>
            Better Clips requests <b>unlisted</b> on YouTube. Anyone with the
            link can watch and share it. Google may restrict the video to
            private instead. Check the actual visibility in{" "}
            <Link href={STUDIO}>YouTube Studio</Link> before sharing.
          </p>
          <p>
            For a local recording without an upload, use OBS’s own
            <b> Save Replay</b> action instead of the Better Clips shortcut.
          </p>
        </Q>
        <Q q="What if the upload fails?">
          <p>
            Your MP4 stays on your computer. Check the Better Clips panel in OBS
            for the upload status. If the connection dropped, check YouTube
            Studio before retrying to avoid uploading the same replay twice.
          </p>
        </Q>
        <Q q="How much space do I have?">
          <p>
            The private library holds finished edits up to{" "}
            <b>512 MiB per file</b> and <b>5 GiB per account</b>. Saves in
            progress count toward the limit. OBS replays and other YouTube links
            don’t use this space.
          </p>
        </Q>
      </Section>

      <Section title="Editing and publishing">
        <Q q="Can I try the editor without installing OBS?">
          <p>
            Yes. <Link href={`${APP_PATH}?edit=new`}>Open the editor</Link> and
            choose <b>Try the sample video</b> or select an MP4 up to 512 MiB.
            Use Quick edit to trim the replay, crop it for a phone or add text.
            For more control, open the full FilmCraft timeline.
          </p>
        </Q>
        <Q q="How do I edit an OBS replay?">
          <p>
            Choose <b>Edit in FilmCraft</b> on your dashboard. Where the
            optional importer is enabled, it can try to load an authorized
            public or unlisted OBS upload that isn’t made for kids. You don’t
            need to grant folder access or put a code in the description for
            these uploads.
          </p>
          <p>
            If the replay can’t load, select your local MP4. The importer can’t
            access private videos, and even eligible videos may be unavailable.
            You don’t need to change your video’s visibility.
          </p>
        </Q>
        <Q q="What happens when I save an edit?">
          <p>
            Choose <b>Export MP4</b>. When signed in, choose{" "}
            <b>Save to device and library</b> to download the rendered edit and
            save a private copy in one step. Guests can only use <b>Save MP4</b>{" "}
            to download the file. To publish an edit, upload the MP4 yourself in{" "}
            <Link href={STUDIO}>YouTube Studio</Link>.
          </p>
        </Q>
        <Q q="Can I change or delete a YouTube video here?">
          <p>
            No. Changes in Better Clips affect only your dashboard. Older
            uploads appear as archived links. Manage the original in{" "}
            <Link href={STUDIO}>YouTube Studio</Link>. Changes there don’t sync
            back to Better Clips, so a link may stop working.
          </p>
        </Q>
        <Q q="What about other YouTube links?">
          <p>
            If import is available, sign in and confirm you have permission to
            download and edit your public or unlisted upload and that it isn’t
            made for kids. In YouTube Studio, paste the code from Better Clips
            on its own line in the description. Save and return to verify. You
            can remove the code after importing. The code proves control, not
            permission to download.
          </p>
        </Q>
      </Section>

      <Section title="Help">
        <Q q="Where do I report a problem?">
          <p>
            Open an issue on <Link href={ISSUES}>GitHub</Link>. If you include
            an OBS log from <b>Help → Log Files</b>, remove personal details,
            links, codes and tokens before posting.
          </p>
        </Q>
      </Section>
    </InfoShell>
  )
}

export function Privacy() {
  return (
    <InfoShell
      current="/privacy"
      title="Privacy policy"
      intro={
        <>
          <p>
            This covers the hosted Better Clips app at clips.zabimaru.me and the
            Better Clips plugin for OBS. If you self-host, the web app and its
            storage run in your own Cloudflare account. Questions? Read the{" "}
            <Link href="/faq">FAQ</Link>.
          </p>
          <p className="mt-2">Last updated 19 December 2026.</p>
        </>
      }
    >
      <Section title="What Better Clips stores">
        <Q q="Your account">
          <p>
            Web sign-in requests only your Google account ID and email address (
            <b>openid email</b>) to identify you and open your dashboard. We use
            cookies to complete sign-in and keep you signed in.
          </p>
        </Q>
        <Q q="OBS pairing">
          <p>
            Only when you pair OBS do we also request permission to upload
            videos to YouTube (<b>youtube.upload</b>). This lets the paired
            device send replays even when your browser is closed. We store an
            encrypted Google refresh token for each paired device in Cloudflare
            D1. OBS receives a Better Clips device token, not your Google token.
            We store a hash of the device token and the time it last connected.
          </p>
        </Q>
        <Q q="OBS uploads and dashboard links">
          <p>
            OBS keeps the MP4 and upload queue on your computer. Our Cloudflare
            Worker forwards the video in chunks to YouTube, along with details
            such as its title, description and audience. We request unlisted
            visibility, so anyone with the link can watch. Google may restrict
            the upload to private. We don’t store the original MP4 in R2.
          </p>
          <p>
            D1 stores account, device and upload records, including clip details
            and YouTube video and channel IDs. We use these to show OBS uploads
            and archived links on your dashboard. We don’t sync your channel.
          </p>
        </Q>
        <Q q="Your edits">
          <p>
            Quick edit and FilmCraft run in your browser. Selecting a local MP4
            doesn’t upload it. When you save a rendered edit while signed in,
            the app downloads the MP4 and uploads a private copy to Cloudflare
            R2. Only rendered edits go into this storage. Guests save on their
            device only. Neither action publishes to YouTube.
          </p>
          <p>
            Your browser can store drafts, preferences and edits waiting to
            upload. Clearing site data removes these local records, not your
            downloads or edits already saved in your private library.
          </p>
        </Q>
      </Section>

      <Section title="Google and YouTube">
        <Q q="Google data and YouTube API Services">
          <p>
            Better Clips uses the YouTube Data API only for OBS uploads. Google
            handles the videos and associated data under the{" "}
            <Link href={GOOGLE_PRIVACY}>Google Privacy Policy</Link>. The{" "}
            <Link href={YOUTUBE_TERMS}>YouTube Terms of Service</Link> apply.
          </p>
          <p>
            Better Clips does not sell Google data or use it for ads. We use and
            transfer information from Google APIs in accordance with the{" "}
            <Link href={USER_DATA_POLICY}>
              Google API Services User Data Policy
            </Link>
            , including the Limited Use requirements.
          </p>
        </Q>
        <Q q="Optional imports">
          <p>
            If enabled, choosing <b>Edit in FilmCraft</b> on an eligible OBS
            upload sends the video and channel IDs to a separate importer. It
            uses yt-dlp to try to load a permitted public or unlisted video that
            isn’t made for kids. It doesn’t use your Google credentials, sign-in
            cookies or private videos. It doesn’t need access to your recording
            folder.
          </p>
          <p>
            For other YouTube links we store the video ID and a one-hour code
            linked to your account. We send both to the importer to check the
            video description. Anyone who sees the description can see that
            code. You can remove it after importing.
          </p>
        </Q>
        <Q q="Visiting YouTube">
          <p>
            If you follow a YouTube link or upload your own MP4 in YouTube
            Studio, you interact directly with Google. See the{" "}
            <Link href={GOOGLE_PRIVACY}>Google Privacy Policy</Link> for how
            Google handles your data.
          </p>
        </Q>
      </Section>

      <Section title="Your choices">
        <Q q="How long is data kept?">
          <p>
            We keep your sign-in ID and email for the life of the account. You
            can remove clips and archived links from your library without
            changing files on your computer or videos on YouTube. Keep your own
            copies. We don’t guarantee storage or availability.
          </p>
        </Q>
        <Q q="Removing access">
          <p>
            Choose <b>Unpair this OBS</b> in{" "}
            <b>Tools → Better Clips Settings</b> or remove the device in the app
            under <b>Settings → Account</b>. This removes its stored refresh
            token and stops future uploads from that device. To revoke the
            Google grant itself, remove Better Clips in{" "}
            <Link href={GOOGLE_PERMISSIONS}>your Google Account</Link>. This can
            affect other paired devices. Neither action deletes saved edits,
            local MP4s or YouTube videos.
          </p>
        </Q>
        <Q q="Delete your hosted account or ask a privacy question">
          <p>
            To delete your account, email{" "}
            <Link href="mailto:aarshpersonal@proton.me">
              aarshpersonal@proton.me
            </Link>{" "}
            from your sign-in address with the subject “Delete my Better Clips
            account”. We verify your request before removing your hosted account
            records and library files. This does not delete videos on YouTube or
            local recordings. Use the same address for privacy questions. Do not
            send passwords or tokens.
          </p>
        </Q>
      </Section>
    </InfoShell>
  )
}

export function Terms() {
  return (
    <InfoShell
      current="/terms"
      title="Terms of service"
      intro={
        <>
          <p>
            These terms cover the hosted Better Clips app at clips.zabimaru.me
            and the Better Clips plugin for OBS. By using Better Clips you agree
            to them. See also the <Link href="/privacy">privacy policy</Link>.
          </p>
          <p className="mt-2">Last updated 19 December 2026.</p>
        </>
      }
    >
      <Section title="The service">
        <Q q="What Better Clips is">
          <p>
            The paired OBS plugin saves replays locally and sends them through
            Better Clips to your YouTube channel. The web app lists those
            uploads and lets you edit videos in your browser. Saving a rendered
            edit downloads the MP4 and, if you’re signed in, stores a private
            copy in your library. Library limits are 512 MiB per file and 5 GiB
            per account.
          </p>
        </Q>
        <Q q="Provided as is">
          <p>
            Better Clips is free, open-source software, provided as is, without
            warranties of any kind. It may change, be unavailable or stop, and a
            clip can fail to upload. Keep copies of clips that matter to you. To
            the extent the law allows, we are not liable for lost clips, lost
            data, or indirect or consequential damages from using Better Clips.
          </p>
        </Q>
        <Q q="Fair use of the hosted app">
          <p>
            Don&apos;t use Better Clips to break the law, to infringe
            others&apos; rights, or to attack or overload the service. We may
            suspend an account that does.
          </p>
        </Q>
      </Section>

      <Section title="YouTube">
        <Q q="OBS uploads">
          <p>
            Better Clips uses YouTube API Services only to upload OBS replays.
            By using this feature you agree to be bound by the{" "}
            <Link href={YOUTUBE_TERMS}>YouTube Terms of Service</Link>. Google
            handles your information as described in the{" "}
            <Link href={GOOGLE_PRIVACY}>Google Privacy Policy</Link>.
          </p>
          <p>
            Pairing authorizes Better Clips to upload your OBS replays as
            unlisted videos. Anyone with the link can watch and share them.
            Google may limit uploads to private. You’re responsible for
            correctly declaring whether each upload is made for kids.
          </p>
        </Q>
        <Q q="Managing videos and publishing edits">
          <p>
            The dashboard doesn’t sync your channel. Removing a link here
            doesn’t delete the video on YouTube. Manage videos and publish
            finished edits yourself in <Link href={STUDIO}>YouTube Studio</Link>
            . Better Clips doesn’t upload edits to YouTube.
          </p>
        </Q>
        <Q q="Permission to import">
          <p>
            Only import public or unlisted uploads you control that aren’t made
            for kids and that you have permission to download and edit under
            applicable law and platform terms. Neither pairing OBS nor adding a
            verification code to a description grants those rights. Import is
            optional and not guaranteed.
          </p>
        </Q>
      </Section>

      <Section title="Your content">
        <Q q="Your clips are yours">
          <p>
            You keep your rights to your clips. You let Better Clips process,
            store and deliver your videos only as needed to provide the features
            you use.
          </p>
        </Q>
        <Q q="What you're responsible for">
          <ul>
            <li>
              Having the right to record and share what you clip, and following
              the rules of the games and platforms you use.
            </li>
            <li>
              Getting any necessary consent to record and upload other people’s
              voices or images, and choosing who can see anything you publish.
            </li>
          </ul>
        </Q>
      </Section>

      <Section title="Ending">
        <Q q="Disconnect or delete your account">
          <p>
            You can stop using Better Clips at any time. Unpair OBS in{" "}
            <b>Tools → Better Clips Settings</b>. To delete your hosted account,
            email{" "}
            <Link href="mailto:aarshpersonal@proton.me">
              aarshpersonal@proton.me
            </Link>{" "}
            from your sign-in address with the subject “Delete my Better Clips
            account”. This does not delete videos on YouTube or local
            recordings.
          </p>
        </Q>
        <Q q="Open source and self-hosting">
          <p>
            The plugin and the app are licensed under the{" "}
            <Link href={`${REPO}/blob/main/LICENSE`}>GPL-2.0</Link>. A copy you
            host yourself runs in your own Cloudflare account; these terms cover
            the hosted app.
          </p>
        </Q>
        <Q q="Changes and contact">
          <p>
            We may update these terms and will change the date above when we do.
            Questions? Email{" "}
            <Link href="mailto:aarshpersonal@proton.me">
              aarshpersonal@proton.me
            </Link>{" "}
            or open an issue on <Link href={ISSUES}>GitHub</Link>.
          </p>
        </Q>
      </Section>
    </InfoShell>
  )
}
