import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CopyIcon,
} from "@phosphor-icons/react"
import { toast } from "sonner"
import { SignIn } from "@/components/sign-in"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { Input } from "@/components/ui/input"
import { api, SignInError, youtubeStudioUrl } from "@/lib/api"
import { useMe } from "@/lib/settings"

function videoFrom(link: string) {
  if (!URL.canParse(link)) return null
  const { protocol, hostname, pathname, searchParams } = new URL(link)

  if (protocol !== "https:") return null

  const id =
    hostname === "youtu.be"
      ? pathname.slice(1)
      : /^(www\.|m\.)?youtube\.com$/.test(hostname)
        ? pathname === "/watch"
          ? searchParams.get("v")
          : pathname.match(/^\/(?:shorts|live)\/([-\w]+)\/?$/)?.[1]
        : null

  return id && /^[-\w]{11}$/.test(id) ? id : null
}

export function YouTubeSource() {
  const { data, error, isPending } = useMe()
  const [link, setLink] = useState("")
  const cache = useQueryClient()

  const request = useMutation({
    mutationFn: async () => {
      const videoId = videoFrom(link.trim())

      if (!videoId)
        throw new Error(
          "Paste a YouTube video or Short link, starting with https://."
        )

      return { ...(await api.startImport(videoId)), videoId }
    },
    onSuccess: ({ id }) =>
      cache.invalidateQueries({ queryKey: ["editor-clip", id] }),
  })

  const result = request.data

  if (error instanceof SignInError) return <SignIn />

  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col justify-center gap-6 px-6 py-12 text-sm leading-relaxed">
      <a
        className="flex w-fit items-center gap-2 text-muted-foreground hover:text-foreground"
        href="/apps/"
      >
        <ArrowLeftIcon />
        Library
      </a>
      <h1 className="text-3xl font-semibold tracking-tight">
        {result ? "Verify your video" : "Edit a YouTube video"}
      </h1>
      {isPending ? (
        <p role="status">Checking availability…</p>
      ) : !data?.importsEnabled ? (
        <p>
          {error?.message ?? "YouTube import isn’t available here."}{" "}
          <a className="underline" href="/apps/?edit=new">
            Open an MP4 instead
          </a>
        </p>
      ) : result ? (
        <>
          <p>
            Add this line to your video description in YouTube Studio and save
            it. It shows you control the video without giving us access to your
            channel.
          </p>
          <div className="flex items-center gap-2 rounded-lg border bg-muted p-3">
            <code className="min-w-0 flex-1 text-xs break-all select-all">
              {result.proof}
            </code>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(result.proof)
                  toast.success("Code copied")
                } catch {
                  toast.error("Select the code and copy it manually.")
                }
              }}
            >
              <CopyIcon />
              Copy
            </Button>
          </div>
          <a
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 font-medium hover:underline"
            href={youtubeStudioUrl(result.videoId)}
          >
            Open video details in Studio <ArrowSquareOutIcon />
          </a>
          <p className="text-muted-foreground">
            Return here within an hour. You can remove the line after the editor
            opens. Save your finished edit to your device and library to use it
            again without the code.
          </p>
          <a
            href={`/apps/?edit=${result.id}`}
            className={buttonVariants({ size: "lg" })}
          >
            Verify and open editor
          </a>
          <Button variant="link" onClick={() => request.reset()}>
            Use another video
          </Button>
        </>
      ) : (
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault()
            request.mutate()
          }}
        >
          <p>
            Use your own public or unlisted upload, up to 512 MiB. We’ll ask you
            to temporarily add a code to its description.
          </p>
          <label className="block font-medium">
            Video link
            <Input
              className="mt-2"
              required
              placeholder="https://youtu.be/…"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
          <label className="flex items-start gap-3">
            <input
              className="mt-1 size-4 shrink-0 accent-primary"
              type="checkbox"
              required
            />
            I have permission to download and edit this video, and it isn’t made
            for kids.
          </label>
          {request.error && (
            <p role="alert" className="text-destructive">
              {request.error.message}
            </p>
          )}
          <Button
            type="submit"
            size="lg"
            className="w-full"
            disabled={request.isPending}
          >
            {request.isPending ? "Getting code…" : "Get verification code"}
          </Button>
        </form>
      )}
    </main>
  )
}
