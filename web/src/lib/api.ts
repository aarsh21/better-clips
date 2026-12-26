type ApiClip = {
  id: string
  videoId: string | null
  privacy: "private" | "unlisted" | "public" | null
  madeForKids: 0 | 1 | null
  autoImport: 0 | 1
  proof?: string
  title: string
  description: string
  category: string
  recordedAt: string
  uploaded: string
  durationSeconds: number | null
}

export type Clip = Omit<ApiClip, "madeForKids" | "autoImport"> & {
  madeForKids: boolean | null
  key: string
  url: string
  canImport: boolean
  day: string
  time: string
}

const clipPath = (id: string) => `/api/clips/${encodeURIComponent(id)}`

function parseClip(raw: ApiClip): Clip {
  const recorded = new Date(raw.recordedAt)

  return {
    ...raw,
    key: `${raw.videoId ? "youtube" : "library"}/${raw.id}`,
    url: raw.videoId
      ? `https://youtu.be/${encodeURIComponent(raw.videoId)}`
      : `${clipPath(raw.id)}/media`,
    madeForKids: raw.madeForKids === null ? null : raw.madeForKids === 1,
    canImport: !raw.videoId || raw.autoImport === 1,
    category: raw.category.replace(/[-_]+/g, " ").trim(),
    day: localDay(recorded),
    time: recorded.toTimeString().slice(0, 8),
  }
}

export const durationOf = (clip: Clip) => clip.durationSeconds ?? 0
export const displayTitle = (clip: Clip) => clip.title

/* "Clip 3 · Counter Strike 2", for toasts and confirmations outside the
 * grid, where the category isn't shown next to the title. */
export const longTitle = (c: Clip) =>
  c.category && !c.title.includes(c.category)
    ? `${displayTitle(c)} · ${c.category}`
    : displayTitle(c)

export function localDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const dayFormats: Partial<Record<"short" | "withYear", Intl.DateTimeFormat>> =
  {}

export function dayLabel(day: string) {
  const today = new Date()
  const yesterday = new Date(today.getTime() - 86_400_000)

  if (day === localDay(today)) return "Today"

  if (day === localDay(yesterday)) return "Yesterday"
  const [y, mo, d] = day.split("-").map(Number)
  const date = new Date(y, mo - 1, d)

  if (Number.isNaN(date.getTime())) return date.toLocaleDateString()

  // Project the normalized local day into UTC so cached formats survive time zone changes.
  const utcDay = new Date(0).setUTCFullYear(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  )

  const key = y === today.getFullYear() ? "short" : "withYear"

  dayFormats[key] ??= new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(key === "withYear" && { year: "numeric" }),
  })

  return dayFormats[key].format(utcDay)
}

export function formatDuration(seconds: number) {
  if (!seconds) return ""
  const s = Math.round(seconds)

  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

export class SignInError extends Error {}

export const loginUrl = "/api/library/connect?purpose=login"

export const youtubeStudioUrl = (videoId: string) =>
  `https://studio.youtube.com/video/${encodeURIComponent(videoId)}/edit`

export type Me = {
  email: string
  importsEnabled: boolean
  devices: { id: string; lastSeen: number | null }[]
  clipCount: number
}

/* The account this tab started with (hosted app). If a request answers for
 * another one, someone signed in or out in another tab: start over, so
 * nothing cached for the old account is shown or used. Every change this
 * tab makes names the account, and the server refuses it for another. */
let account: string | null = null
export const currentAccount = () => account

const tabs =
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel("clips-account")

/* Another tab signed in or out: start over now. */
if (tabs)
  tabs.onmessage = (e) => {
    if (e.origin !== location.origin) return

    if (account !== null && e.data !== account) location.reload()
  }

/* Tells the other tabs this one's account changed. */
export function announceAccountChange() {
  tabs?.postMessage(null)
}

function checkAccount(res: Response) {
  const now = res.headers.get("x-clips-account")

  if (!now) return

  if (account === null) {
    account = now
    tabs?.postMessage(now)
  }

  if (now !== account) {
    tabs?.postMessage(now)
    location.reload()
  }
}

export async function checkedFetch(url: string, init?: RequestInit) {
  const method = init?.method ?? "GET"
  const headers = new Headers(init?.headers)

  if (account && method !== "GET") headers.set("x-clips-account", account)
  const res = await fetch(url, { ...init, headers })

  checkAccount(res)

  if (
    method === "PUT" &&
    (res.status === 308 || res.status === 429 || res.status >= 500)
  )
    return res

  if (!res.ok) {
    const data = await res.json().catch(() => ({}))

    if (data.auth === "google")
      throw new SignInError("Sign in to see your clips")

    if (data.account === "changed") {
      location.reload()
      throw new Error(data.error)
    }

    throw new Error(data.error ?? `Request failed (${res.status})`)
  }

  return res
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await checkedFetch(url, init)

  // SAFETY: every route is served by worker/index.ts, which returns T on success.
  return (await res.json()) as T
}

export async function openSource(clip: Clip, signal: AbortSignal) {
  const response = await checkedFetch(
    clip.videoId
      ? `/api/library/import/${encodeURIComponent(clip.id)}`
      : clip.url,
    { method: clip.videoId ? "POST" : "GET", redirect: "error", signal }
  )

  if (!account || response.headers.get("x-clips-account") !== account) {
    await response.body?.cancel()
    throw new Error("Your account changed. Reload the library.")
  }

  return response
}

const json = (body: Record<string, string | boolean | number>) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

export const api = {
  clips: () =>
    request<{ clips: ApiClip[]; returning: boolean }>("/api/clips").then(
      ({ clips, returning }) => ({ clips: clips.map(parseClip), returning })
    ),
  editorClip: (id: string) => request<ApiClip>(clipPath(id)).then(parseClip),
  renameClip: (id: string, title: string) =>
    request<{ ok: true }>(clipPath(id), {
      ...json({ title }),
      method: "PATCH",
    }),
  deleteClip: (id: string) =>
    request<{ ok: true }>(clipPath(id), { method: "DELETE" }),
  startImport: (videoId: string) =>
    request<{ id: string; proof: string }>(
      "/api/library/import",
      json({ videoId, permitted: true })
    ),
  startEditUpload: (body: {
    kind: "edit"
    jobId: string
    title: string
    description: string
    category: string
    recordedAt: string
    size: number
  }) =>
    request<{ sessionUrl: string; clipId: string }>(
      "/api/library/upload/start",
      json(body)
    ),
  finishEditUpload: (clipId: string) =>
    request<{ url: string }>("/api/library/upload/complete", json({ clipId })),
  cancelEditUpload: (jobId: string) =>
    request<{ ok: true }>("/api/library/upload/cancel", json({ jobId })),
  removeDevice: (id: string) =>
    request<{ unpaired: true }>(
      `/api/library/devices/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  me: () => request<Me>("/api/me"),
  logout: () => request<{ ok: true }>("/api/auth/logout", { method: "POST" }),
}
