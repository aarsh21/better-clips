import type { Context, Hono } from "hono"
import { decrypt, encrypt, isText, local, type Library } from "./hosted"
import { uploadAccess } from "./identity"
import { validTitle } from "./uploads"

const path = "/api/library/obs/upload"
const reconnect = "Pair OBS again to allow YouTube uploads."
const pending = "YouTube hasn’t confirmed this upload yet. Retry from OBS."
const day = 86400000

// Google's resumable upload sessions last up to one week (Cloud Storage
// resumable uploads docs: cloud.google.com/storage/docs/resumable-uploads);
// YouTube's guide says each session URI has a finite lifetime and returns 404:
// https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
const sessionLifetime = 7 * day

type Session = {
  url: string
  token: string
  until: number
  finalAttempted?: boolean
}

type Receipt = {
  id: string
  snippet?: { channelId?: string }
  status?: {
    privacyStatus?: string
    madeForKids?: boolean
    selfDeclaredMadeForKids?: boolean
  }
}

function uploadError(c: Context<Library>, status: number) {
  // OBS clears its pairing on 401. Only a missing device or revoked grant
  // warrants that, not Google's rejection of a short-lived access token.
  if (status === 404 || status === 410)
    return c.json(
      { error: "YouTube upload expired. Check Studio before retrying." },
      410
    )

  if (status === 403 || status === 429)
    return c.json(
      {
        error:
          "YouTube declined this upload. Check your channel and upload limits.",
      },
      status
    )

  if (status === 400)
    return c.json({ error: "YouTube rejected the video or its details." }, 400)

  return c.json({ error: pending }, 502)
}

export function obsUploadRoutes(app: Hono<Library>) {
  app.post(path + "/start", async (c) => {
    const device = c.get("who").device!

    const { title, description, category, recordedAt, madeForKids, size } =
      await c.req.json()

    if (
      !validTitle(title) ||
      !isText(description) ||
      /[<>]/.test(title + description) ||
      new TextEncoder().encode(description).length > 5000 ||
      !isText(category) ||
      category.length > 512 ||
      !isText(recordedAt) ||
      !Number.isFinite(Date.parse(recordedAt)) ||
      (madeForKids !== true && madeForKids !== false) ||
      !Number.isSafeInteger(size) ||
      size < 12
    )
      return c.json(
        { error: "Check the title, description, video and audience in OBS." },
        400
      )

    const access = await uploadAccess(c.env, device)

    if (!access) return c.json({ error: reconnect }, 401)
    // The local OAuth fixture owns the upload endpoint too. Never fall through to live Google in tests.
    const fixture = local(c.env.GOOGLE_OAUTH)
    const origin = fixture ?? "https://www.googleapis.com"

    const result = await fetch(
      `${origin}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&notifySubscribers=false`,
      {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
        headers: {
          authorization: `Bearer ${access.token}`,
          "content-type": "application/json",
          "x-upload-content-type": "video/mp4",
          "x-upload-content-length": String(size),
        },
        body: JSON.stringify({
          snippet: { title: title.trim(), description, categoryId: "20" },
          status: {
            privacyStatus: "unlisted",
            selfDeclaredMadeForKids: madeForKids,
          },
        }),
      }
    )

    const location = result.headers.get("location")
    await result.body?.cancel()

    if (!result.ok) return uploadError(c, result.status)

    if (!location || !URL.canParse(location))
      return c.json({ error: pending }, 502)
    const url = new URL(location)

    if (
      url.username ||
      url.password ||
      (fixture
        ? url.origin !== origin
        : url.protocol !== "https:" ||
          !url.hostname.endsWith(".googleapis.com"))
    )
      return c.json({ error: "Unexpected YouTube upload address." }, 502)

    const clipId = crypto.randomUUID()

    const session = await encrypt(
      c.env,
      JSON.stringify({ url: url.href, ...access })
    )

    await c.env.DB.prepare(
      `INSERT INTO obs_uploads(id,device,title,description,category,recordedAt,madeForKids,size,session_enc,expires)
      VALUES(?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        clipId,
        device,
        title.trim(),
        description,
        category,
        new Date(recordedAt).toISOString(),
        Number(madeForKids),
        size,
        session,
        Date.now() + day
      )
      .run()

    return c.json({
      clipId,
      sessionUrl: `${new URL(c.req.url).origin}${path}/${clipId}`,
    })
  })

  app.put(path + "/:id", async (c) => {
    const { userId, device } = c.get("who")
    const id = c.req.param("id")
    const db = c.env.DB

    const row = await db
      .prepare(
        "SELECT size,session_enc FROM obs_uploads WHERE id=? AND device=? AND expires>?"
      )
      .bind(id, device!, Date.now())
      .first<{ size: number; session_enc: string }>()

    if (!row) {
      // The last PUT can succeed even when OBS never received the response.
      const saved = await db
        .prepare(
          "SELECT 1 FROM clips WHERE id=? AND user_id=? AND device=? AND videoId IS NOT NULL"
        )
        .bind(id, userId, device!)
        .first()

      return saved
        ? c.json({ id })
        : c.json({ error: "Upload unavailable or expired." }, 404)
    }

    const range = c.req.header("content-range") ?? ""
    const query = range === `bytes */${row.size}`
    const match = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/)

    const start = Number(match?.[1]),
      end = Number(match?.[2])

    const length = query ? 0 : end - start + 1

    if (
      (!query &&
        (!match ||
          Number(match[3]) !== row.size ||
          end >= row.size ||
          length <= 0 ||
          length > 8388608)) ||
      Number(c.req.header("content-length") ?? 0) !== length ||
      c.req.header("content-encoding") ||
      c.req.header("content-type") !== "video/mp4"
    )
      return c.json({ error: "Invalid replay range." }, 400)

    const session: Session = JSON.parse(await decrypt(c.env, row.session_enc))
    const final = end === row.size - 1
    const retryFinal = final && !!session.finalAttempted
    const expired = Date.now() >= session.until
    const body = query ? "" : await c.req.arrayBuffer()
    const signal = AbortSignal.timeout(55000)

    // Checkpoint before the last write: even if this Worker disappears, the
    // next request must ask the same session for a receipt before sending data.
    const checkpoint = async (refresh: boolean) => {
      if (refresh) {
        const access = await uploadAccess(c.env, device!, signal)

        if (!access) return c.json({ error: reconnect }, 401)
        Object.assign(session, access)
      }

      if (final) session.finalAttempted = true
      const sealed = await encrypt(c.env, JSON.stringify(session))

      // Keep the row alive as long as Google's session can recover the upload:
      // one week after a final attempt, and another day on ordinary checkpoints.
      const expires =
        Date.now() + (session.finalAttempted ? sessionLifetime : day)

      const saved = await db
        .prepare(
          "UPDATE obs_uploads SET session_enc=?,expires=? WHERE id=? AND device=? AND session_enc=?"
        )
        .bind(sealed, expires, id, device!, row.session_enc)
        .run()

      if (!saved.meta.changes) return c.json({ error: pending }, 409)
      row.session_enc = sealed
    }

    if (expired || (final && !retryFinal)) {
      const error = await checkpoint(expired)

      if (error) return error
    }

    const put = async (probe: boolean) => {
      const response = await fetch(session.url, {
        method: "PUT",
        redirect: "manual",
        signal,
        headers: {
          authorization: `Bearer ${session.token}`,
          "content-range": probe ? `bytes */${row.size}` : range,
          "content-type": "video/mp4",
        },
        body: probe ? "" : body,
      }).catch(() => null)

      if (!response) return { status: 502 }

      if (!response.ok) {
        await response.body?.cancel()

        return { status: response.status, range: response.headers.get("range") }
      }

      // Only Google's final upload receipt can enroll a video for editing.
      const receipt = await response.json<Receipt>().catch(() => null)

      if (!isText(receipt?.id) || !/^[-\w]{11}$/.test(receipt.id))
        return { status: 502 }

      return { status: response.status, receipt }
    }

    const transfer = async (probe: boolean) => {
      if (probe) {
        const progress = await put(true)
        // Replay a chunk only if Google confirms none of it was accepted.
        // For partial progress, return the actual Range so OBS can resume.
        const before = start ? `bytes=0-${start - 1}` : null

        if (query || progress.status !== 308 || progress.range !== before)
          return progress
      }

      const result = await put(false)

      if (final && (result.status >= 500 || result.status === 408))
        return put(true)

      return result
    }

    let result = await transfer(query || retryFinal)

    if (result.status === 401 && !expired) {
      const error = await checkpoint(true)

      if (error) return error
      result = await transfer(true)
    }

    if (result.status === 308) {
      if (result.range) c.header("Range", result.range)

      return c.body(null, 308)
    }

    const receipt = result.receipt

    if (!receipt) return uploadError(c, result.status)

    const channel = receipt.snippet?.channelId
    const privacy = receipt.status?.privacyStatus

    const [saved] = await db.batch([
      db
        .prepare(
          `INSERT INTO clips(id,user_id,device,title,description,category,recordedAt,uploaded,videoId,channelId,privacy,madeForKids,size)
        SELECT id,?,device,title,description,category,recordedAt,?,?,?,?,max(madeForKids,?),0 FROM obs_uploads WHERE id=? AND device=?`
        )
        .bind(
          userId,
          new Date().toISOString(),
          receipt.id,
          channel && /^UC[-\w]{22}$/.test(channel) ? channel : null,
          privacy === "unlisted" || privacy === "public" ? privacy : "private",
          Number(
            !!(
              receipt.status?.madeForKids ||
              receipt.status?.selfDeclaredMadeForKids
            )
          ),
          id,
          device!
        ),
      db
        .prepare("DELETE FROM obs_uploads WHERE id=? AND device=?")
        .bind(id, device!),
    ])

    return saved.meta.changes ? c.json({ id }) : c.json({ error: pending }, 409)
  })

  app.on(["GET", "POST"], [path + "/complete", path + "/status"], async (c) => {
    const { userId, device } = c.get("who")

    const id =
      c.req.method === "POST"
        ? (await c.req.json()).clipId
        : c.req.query("clipId")

    if (!isText(id)) return c.json({ error: "Missing clip ID." }, 400)

    const saved = await c.env.DB.prepare(
      "SELECT 1 FROM clips WHERE id=? AND user_id=? AND device=? AND videoId IS NOT NULL"
    )
      .bind(id, userId, device!)
      .first()

    return saved
      ? c.json({
          status: "ready",
          url: `${new URL(c.req.url).origin}/apps/?edit=${id}`,
        })
      : c.json({ error: "Upload not found." }, 404)
  })
}
