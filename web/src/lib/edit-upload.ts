import { useEffect } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, checkedFetch, currentAccount } from "./api"
import type { QuickEdit } from "./filmcraft"
import { useAccount } from "./settings"

export function hasQuickEdit(edit: QuickEdit, duration?: number) {
  return (
    edit.start > 0 ||
    (edit.end > 0 && edit.end !== duration) ||
    edit.vertical ||
    !!edit.text.trim() ||
    edit.volume !== 100
  )
}

type Details = Omit<Parameters<typeof api.startEditUpload>[0], "jobId" | "kind">

type Job = {
  id: string
  account: string
  details: Details
  percent: number
  clipId?: string
  url?: string
  error?: string
}

export type Upload = Job & { active: boolean }

// Earlier queues may contain original recordings, not finished edits.
const namespace = "clips-finished-edits"

// Keep the large blobs out of progress writes. Commit both stores before
// starting a transfer, and release the media when the job finishes.
function store<T>(
  mode: IDBTransactionMode,
  run: (jobs: IDBObjectStore, media: IDBObjectStore) => IDBRequest<T>
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(namespace, 1)
    open.onupgradeneeded = () => {
      open.result
        .createObjectStore("jobs", { keyPath: ["account", "id"] })
        .createIndex("account", "account")
      open.result.createObjectStore("media")
    }

    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction(["jobs", "media"], mode)
      db.close()
      tx.onabort = () => reject(tx.error)

      try {
        const request = run(tx.objectStore("jobs"), tx.objectStore("media"))
        tx.oncomplete = () => resolve(request.result)
      } catch (error) {
        tx.abort()
        reject(error)
      }
    }
  })
}

const transfers = new Map<string, AbortController>()

const events =
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel(namespace)

const lock = (id: string) => `${namespace}:${id}`

function checkAccount(account: string | null): asserts account is string {
  if (!account || account !== currentAccount())
    throw new Error("Your account changed. Reload the library.")
}

events?.addEventListener("message", ({ data }) => {
  if (data.stop && data.account === currentAccount())
    transfers.get(data.stop)?.abort()
})

async function runJob(account: string, id: string, refresh: () => void) {
  await navigator.locks.request(
    lock(id),
    { ifAvailable: true },
    async (held) => {
      if (!held) return

      const key = [account, id]

      const job: Job | undefined = await store("readonly", (jobs) =>
        jobs.get(key)
      )

      if (!job || job.url) return
      const controller = new AbortController()
      const { signal } = controller
      transfers.set(id, controller)

      const checkpoint = async () => {
        await store("readwrite", (jobs, media) => {
          if (job.url) media.delete(key)

          return jobs.put(job)
        })
        refresh()
      }

      let step = "Upload"

      try {
        job.error = undefined
        await checkpoint()

        if (!job.clipId || job.percent < 100) {
          const file: File = await store("readonly", (_, files) =>
            files.get(key)
          )

          signal.throwIfAborted()
          checkAccount(account)

          const target = await api.startEditUpload({
            ...job.details,
            kind: "edit",
            jobId: id,
          })

          const resume = job.clipId === target.clipId
          job.clipId = target.clipId
          await checkpoint()
          await sendExport(
            account,
            target,
            file,
            async (percent) => {
              job.percent = percent
              await checkpoint()
            },
            resume,
            signal
          )
        }

        // Only a matching final receipt checkpoints 100%. A lost confirmation
        // can then be retried without uploading the file again.
        step = "Library confirmation"
        signal.throwIfAborted()
        checkAccount(account)
        job.url = (await api.finishEditUpload(job.clipId)).url
        await checkpoint()
      } catch (error) {
        if (!signal.aborted)
          job.error = `${step}: ${error instanceof Error ? error.message : "Try again."}`
        await checkpoint()
      } finally {
        transfers.delete(id)
      }
    }
  )
}

export function useUploads() {
  const account = useAccount() ? currentAccount() : null
  const cache = useQueryClient()

  const query = useQuery({
    queryKey: ["uploads", account],
    networkMode: "always",
    enabled: !!account,
    queryFn: async () => {
      checkAccount(account)

      const jobs: Job[] = await store("readonly", (jobs) =>
        jobs.index("account").getAll(account)
      )

      const held = jobs.length ? (await navigator.locks.query()).held : []

      return jobs.map((job) => ({
        ...job,
        active: !!held?.some((item) => item.name === lock(job.id)),
      }))
    },
    // A crashed/reloaded tab releases its lock without sending an event.
    refetchInterval: (q) =>
      q.state.data?.some((job) => job.active) ? 2000 : false,
  })

  useEffect(() => {
    function update({ data }: MessageEvent) {
      if (data.account !== account) return

      if (data.refresh)
        void cache.invalidateQueries({ queryKey: ["uploads", account] })

      if (data.library) void cache.invalidateQueries({ queryKey: ["clips"] })
    }

    events?.addEventListener("message", update)

    return () => events?.removeEventListener("message", update)
  }, [account, cache])

  function refresh(library = false) {
    events?.postMessage({ account, refresh: true, library })
    void cache.invalidateQueries({ queryKey: ["uploads", account] })

    if (library) void cache.invalidateQueries({ queryKey: ["clips"] })
  }

  function pause(id: string) {
    if (!account || account !== currentAccount()) return
    transfers.get(id)?.abort()
    events?.postMessage({ account, stop: id })
  }

  function resume(id: string) {
    if (!account || account !== currentAccount()) return
    void runJob(account, id, () => refresh())
      .catch(() =>
        toast.error("Can’t read this upload. Check browser storage.")
      )
      .finally(() => refresh(true))
  }

  async function enqueue(details: Details, file: File) {
    checkAccount(account)

    if (file.size < 12 || file.size > 512 * 1024 * 1024)
      throw new Error("Choose an MP4 up to 512 MiB for your library.")

    if (!navigator.locks)
      throw new Error("Use a browser with Web Locks on a secure connection.")
    const id = crypto.randomUUID()

    const job: Job = { id, account, details, percent: 0 }

    await store("readwrite", (jobs, files) => {
      files.add(file, [account, id])

      return jobs.add(job)
    }).catch(() => {
      throw new Error(
        "Couldn’t queue the library copy. Free up browser storage, then retry."
      )
    })
    resume(id)

    return id
  }

  async function remove(id: string) {
    checkAccount(account)
    pause(id)
    await navigator.locks.request(lock(id), async () => {
      await api.cancelEditUpload(id)
      await store("readwrite", (jobs, files) => {
        files.delete([account, id])

        return jobs.delete([account, id])
      })
    })
    refresh(true)
  }

  return {
    account,
    jobs: query.data ?? [],
    error: query.error,
    enqueue,
    resume,
    pause,
    remove,
  }
}

// Probe the existing upload after a reload or a lost response, including
// when the server may already have received the final chunk.
async function sendExport(
  account: string,
  { sessionUrl, clipId }: Awaited<ReturnType<typeof api.startEditUpload>>,
  file: File,
  progress: (percent: number) => Promise<void>,
  resume: boolean,
  signal: AbortSignal
) {
  const url = `/api/library/upload/${encodeURIComponent(clipId)}`

  if (
    !clipId ||
    new URL(sessionUrl, location.origin).href !== location.origin + url
  )
    throw new Error("Invalid library upload address.")

  let offset = 0
  let probe = resume
  let failures = 0

  for (;;) {
    signal.throwIfAborted()
    checkAccount(account)
    const end = Math.min(offset + 8 * 1024 * 1024, file.size)

    // The library returns 308 without a Location. Manual redirect mode would
    // hide both that status and the acknowledged Range from the browser.
    const res = await checkedFetch(url, {
      method: "PUT",
      mode: "same-origin",
      headers: {
        "Content-Range": probe
          ? `bytes */${file.size}`
          : `bytes ${offset}-${end - 1}/${file.size}`,
        "Content-Type": "video/mp4",
      },
      body: probe ? new Blob([]) : file.slice(offset, end),
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    }).catch((error) => {
      if (error instanceof TypeError || error.name === "TimeoutError")
        return null
      throw error
    })

    signal.throwIfAborted()

    if (!res || res.status >= 500 || res.status === 429) {
      if (++failures > 3)
        throw new Error(
          "Upload paused. Check your connection, then resume this upload."
        )
      await new Promise((resolve) => window.setTimeout(resolve, 800 * failures))
      probe = true
      continue
    }

    if (res.status === 308) {
      const range = res.headers.get("range")?.match(/^bytes=0-(\d+)$/)
      const next = range ? Number(range[1]) + 1 : 0

      if ((!probe && next <= offset) || next >= file.size)
        throw new Error(
          "The library didn’t confirm the next part. Resume to check this upload."
        )

      if (next > offset) failures = 0
      offset = next
      probe = false
      await progress(Math.floor((100 * offset) / file.size))
      continue
    }

    const receipt = await res.json()

    if (receipt.id !== clipId)
      throw new Error("Missing clip receipt. Resume to check with the library.")
    await progress(100)

    return
  }
}
