// FilmCraft's same-origin host bridge and command API (docs/web.md).
type Engine = {
  importFiles(file: File): Promise<{ items: number[]; errors: string[] }>
  openProject(file: File): Promise<{ missingMedia: number }>
  execute(command: "sequence.inspect"): Promise<{
    durationFrames: number
    settings: {
      width: number
      height: number
      frame_rate: { num: number; den: number }
    }
    video: { items: { clip: number }[] }[]
  }>
  execute(
    command: "media.findMissing"
  ): Promise<{ missing: { path: string }[] }>
  execute(command: "project.inspect"): Promise<{ revision: number }>
  execute(
    command:
      | "timeline.trim"
      | "sequence.settings"
      | "effects.setParam"
      | "mixer.setStrip"
      | "graphics.newText"
      | "file.saveCopy"
      | "jobs.cancel",
    args: Record<string, string | number | boolean | number[]>
  ): Promise<void>
  execute(
    command: "file.newSequence",
    args: { fromItem: number; name: string }
  ): Promise<{ sequence: number }>
  execute(
    command: "file.exportMedia",
    args: { range: "entire"; format: "h264"; path: string }
  ): Promise<{ job: number }>
  execute(command: "jobs.list"): Promise<
    {
      id: number
      progress: number
      finished: boolean
      result?: { error?: string }
    }[]
  >
}

declare global {
  interface Window {
    filmcraft?: Engine
  }
}

const pause = () => new Promise((resolve) => window.setTimeout(resolve, 250))

export type QuickEdit = {
  start: number
  end: number
  vertical: boolean
  volume: number
  text: string
}

export type Draft = {
  name: string
  fingerprint: string
  edit: QuickEdit
  project?: string
}

// Hash every byte, but never load another 512 MiB copy alongside FilmCraft.
export async function fingerprint(file: File, signal?: AbortSignal) {
  const chunk = 8 * 1024 * 1024
  const hashes = []

  for (let offset = 0; offset < file.size; offset += chunk) {
    signal?.throwIfAborted()
    // Reading in parallel would retain every chunk of the recording at once.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop
    const bytes = await file.slice(offset, offset + chunk).arrayBuffer()
    const digest = await crypto.subtle.digest("SHA-256", bytes)
    hashes.push(btoa(String.fromCharCode(...new Uint8Array(digest))))
  }

  return hashes.join("")
}

export async function openTimeline(
  frame: Window,
  file: File,
  title: string,
  draft: Draft,
  signal: AbortSignal
) {
  const engine = frame.filmcraft

  if (!engine)
    throw new Error("FilmCraft did not start. Try opening the clip again.")

  // Pass a File in the editor's realm, backed by the original Blob rather
  // than reading the entire recording into another ArrayBuffer.
  const { items, errors } = await engine.importFiles(
    frame.structuredClone(file)
  )

  signal.throwIfAborted()

  if (!items.length || errors.length)
    throw new Error(
      "FilmCraft couldn’t read this clip. Try an MP4 encoded with H.264."
    )

  if (draft.project) {
    const project = new File([draft.project], "Recovered.fcproj")
    await engine.openProject(frame.structuredClone(project))

    return
  }

  await engine.execute("file.newSequence", { fromItem: items[0], name: title })

  const { settings, video, durationFrames } =
    await engine.execute("sequence.inspect")

  const clip = video[0]?.items[0]?.clip

  if (!clip) throw new Error("This MP4 has no editable video track.")
  const { start, end, vertical, volume, text } = draft.edit
  const fps = settings.frame_rate.num / settings.frame_rate.den
  const first = Math.min(durationFrames - 1, Math.round(start * fps))

  const last = end
    ? Math.min(durationFrames, Math.max(first + 1, Math.round(end * fps)))
    : durationFrames

  // Trim the tail first so both positions refer to the original recording.
  if (last < durationFrames)
    await engine.execute("timeline.trim", {
      clip,
      edge: "out",
      mode: "ripple",
      deltaFrames: last - durationFrames,
    })

  if (first)
    await engine.execute("timeline.trim", {
      clip,
      edge: "in",
      mode: "ripple",
      deltaFrames: first,
    })
  let { width, height } = settings

  if (vertical) {
    const unit = Math.max(1, Math.floor(Math.min(width / 18, height / 32)))
    width = 18 * unit
    height = 32 * unit
    await engine.execute("sequence.settings", { width, height })
    await engine.execute("effects.setParam", {
      clip,
      effect: "motion",
      param: "position",
      value: [width / 2, height / 2],
    })
    await engine.execute("effects.setParam", {
      clip,
      effect: "motion",
      param: "scale",
      value: 100 * Math.max(width / settings.width, height / settings.height),
    })
  }

  if (volume !== 100)
    await engine.execute("mixer.setStrip", {
      strip: "Mix",
      ...(volume
        ? { volumeDb: 20 * Math.log10(volume / 100) }
        : { mute: true }),
    })

  if (text.trim())
    await engine.execute("graphics.newText", {
      text: text.trim(),
      time: 0,
      track: "V2",
      position: [width * 0.06, height * 0.74],
      box: [width * 0.88, height * 0.25],
      size: Math.min(width * 0.075, height * 0.065),
      seconds: (last - first) / fps,
    })
}

// Continue observing the render until the host receives the MP4, or the job
// fails. Hiding the iframe would pause its frame loop and stall the export.
export async function renderTimeline(
  engine: Engine,
  name: string,
  signal: AbortSignal,
  progress: (value: number) => void
) {
  if ((await engine.execute("media.findMissing")).missing.length)
    throw new Error("Relink missing files in FilmCraft before exporting.")
  signal.throwIfAborted()

  const { job } = await engine.execute("file.exportMedia", {
    range: "entire",
    format: "h264",
    path: `/exports/${name}`,
  })

  while (!signal.aborted) {
    const jobs = await engine.execute("jobs.list")
    const result = jobs.find((entry) => entry.id === job)

    if (result?.result?.error) throw new Error(result.result.error)

    if (result) progress(Math.round(result.progress * 100))

    if (result?.finished) return
    await pause()
  }

  await engine.execute("jobs.cancel", { job })
}
