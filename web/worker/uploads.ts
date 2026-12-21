import type { Hono } from "hono"
import { isText, type HostedEnv, type Library } from "./hosted"

const chunk = 8 * 1024 * 1024
const path = "/api/library/upload"
const day = 86400000

export const validTitle = (value: unknown): value is string =>
  isText(value) && !!value.trim() && [...value].length <= 100

export function uploadRoutes(app: Hono<Library>) {
  app.post(path + "/start", async (c) => {
    const { userId } = c.get("who")

    const {
      kind,
      size,
      title,
      description = "",
      category = "",
      recordedAt,
      jobId,
    } = await c.req.json()

    if (!Number.isSafeInteger(size) || size < 12 || size > 64 * chunk)
      return c.json({ error: "Choose an MP4 up to 512 MiB." }, 400)

    if (
      !validTitle(title) ||
      !isText(description) ||
      description.length > 10000 ||
      !isText(category) ||
      category.length > 512 ||
      !isText(recordedAt) ||
      !Number.isFinite(Date.parse(recordedAt)) ||
      kind !== "edit" ||
      !isText(jobId) ||
      !/^[a-f0-9-]{36}$/.test(jobId)
    )
      return c.json({ error: "Invalid clip details." }, 400)
    const db = c.env.DB

    const destination = (clipId: string) =>
      c.json({
        clipId,
        sessionUrl: `${new URL(c.req.url).origin}${path}/${clipId}`,
      })

    const findPrevious = () =>
      db
        .prepare(
          "SELECT id,size,deleting,upload_id,expires FROM clips WHERE user_id=? AND job=?"
        )
        .bind(userId, jobId)
        .first<{
          id: string
          size: number
          deleting: number
          upload_id: string | null
          expires: number | null
        }>()

    // Reply for a row already created for this job. An expired pending upload
    // is renewed in place so its id is usable again and the client restarts
    // from offset 0. Completed rows keep their existing id.
    const answer = async (previous: {
      id: string
      size: number
      deleting: number
      upload_id: string | null
      expires: number | null
    }) => {
      if (previous.size !== size || previous.deleting)
        return c.json({ error: "This upload has changed." }, 409)

      if (!previous.upload_id) return destination(previous.id)

      const now = Date.now()

      if (previous.expires === null || previous.expires > now)
        return destination(previous.id)

      const upload = await c.env.EDITS.createMultipartUpload(
        `edits/${previous.id}`
      )

      const renewed = await db
        .prepare(
          "UPDATE clips SET upload_id=?,parts='[]',expires=? WHERE id=? AND deleting=0 AND upload_id IS NOT NULL AND expires<=?"
        )
        .bind(upload.uploadId, now + day, previous.id, now)
        .run()

      if (!renewed.meta.changes) {
        await upload.abort()

        return c.json({ error: "This upload has changed." }, 409)
      }

      await c.env.EDITS.resumeMultipartUpload(
        `edits/${previous.id}`,
        previous.upload_id
      )
        .abort()
        .catch(() => {})

      return destination(previous.id)
    }

    const previous = await findPrevious()

    if (previous) return answer(previous)

    const id = crypto.randomUUID()
    const upload = await c.env.EDITS.createMultipartUpload(`edits/${id}`)

    // Reserve against the total, including all unfinished transfers, atomically.
    const inserted = await db
      .prepare(
        `INSERT OR IGNORE INTO clips(id,user_id,title,description,category,recordedAt,uploaded,size,job,upload_id,expires)
      SELECT ?,?,?,?,?,?,?,?,?,?,? FROM (SELECT coalesce(sum(size),0) used,count(*) total,count(upload_id) pending FROM clips WHERE user_id=? AND videoId IS NULL AND deleting=0)
      WHERE used+?<=5368709120 AND total<5000 AND pending<32`
      )
      .bind(
        id,
        userId,
        title.trim(),
        description,
        category,
        new Date(recordedAt).toISOString(),
        new Date().toISOString(),
        size,
        jobId,
        upload.uploadId,
        Date.now() + day,
        userId,
        size
      )
      .run()

    if (!inserted.meta.changes) {
      await upload.abort()

      // Another tab may have inserted this job's row after our read above.
      const raced = await findPrevious()

      if (raced) return answer(raced)

      return c.json(
        {
          error:
            "Library full or too many pending saves. Finish pending saves or remove a clip and try again.",
        },
        409
      )
    }

    return destination(id)
  })

  app.put(path + "/:id", async (c) => {
    const req = c.req,
      id = req.param("id")

    const { userId } = c.get("who")

    const db = c.env.DB,
      bucket = c.env.EDITS

    const row = await db
      .prepare(
        `SELECT size,upload_id,parts FROM clips WHERE id=? AND user_id=? AND deleting=0 AND videoId IS NULL AND (expires IS NULL OR expires>?)`
      )
      .bind(id, userId, Date.now())
      .first<{ size: number; upload_id: string | null; parts: string }>()

    if (!row) return c.json({ error: "Upload unavailable or expired." }, 404)
    const { size, upload_id } = row
    const range = req.header("content-range")
    const query = range === `bytes */${size}`

    if (!upload_id) return c.json({ id })
    const parts: R2UploadedPart[] = JSON.parse(row.parts)

    const offset = parts.length * chunk,
      length = Math.min(chunk, size - offset)

    const key = `edits/${id}`

    const progress = (bytes: number) => {
      if (bytes) c.header("Range", `bytes=0-${bytes - 1}`)

      return c.body(null, 308)
    }

    // After a lost final response the object can already exist even though
    // D1 still holds the last checkpoint. Never append to a completed object.
    if (query && (await bucket.head(key))?.size !== size)
      return progress(offset)

    if (!query) {
      if (
        range !== `bytes ${offset}-${offset + length - 1}/${size}` ||
        req.header("content-length") !== String(length) ||
        req.header("content-type") !== "video/mp4" ||
        req.header("content-encoding")
      )
        return c.json(
          { error: "Unexpected MP4 range. Resume this upload." },
          400
        )
      const data = await req.arrayBuffer()

      if (
        data.byteLength !== length ||
        (!offset && new TextDecoder().decode(data.slice(4, 8)) !== "ftyp")
      )
        return c.json({ error: "Choose a valid MP4." }, 400)
      const upload = bucket.resumeMultipartUpload(key, upload_id)
      parts.push(await upload.uploadPart(parts.length + 1, data))

      if (offset + length < size) {
        const saved = await db
          .prepare(
            "UPDATE clips SET parts=? WHERE id=? AND parts=? AND upload_id=? AND deleting=0"
          )
          .bind(JSON.stringify(parts), id, row.parts, upload_id)
          .run()

        return saved.meta.changes
          ? progress(offset + length)
          : c.json({ error: "Upload changed. Resume this upload." }, 409)
      }

      await upload.complete(parts)
    }

    const saved = await db
      .prepare(
        "UPDATE clips SET upload_id=NULL,expires=NULL,parts='[]' WHERE id=? AND deleting=0"
      )
      .bind(id)
      .run()

    if (!saved.meta.changes) {
      await bucket.delete(key)

      return c.json({ error: "Upload expired." }, 410)
    }

    return c.json({ id })
  })

  app.post(path + "/complete", async (c) => {
    const { userId } = c.get("who")
    const { clipId: id } = await c.req.json()

    if (!isText(id)) return c.json({ error: "Missing clip ID." }, 400)

    const ready = await c.env.DB.prepare(
      "SELECT 1 FROM clips WHERE user_id=? AND id=? AND videoId IS NULL AND upload_id IS NULL AND deleting=0"
    )
      .bind(userId, id)
      .first()

    if (!ready) return c.json({ error: "Upload not found." }, 404)

    return c.json({
      status: "ready",
      url: `${new URL(c.req.url).origin}/apps/?edit=${id}`,
    })
  })

  app.post(path + "/cancel", async (c) => {
    const { userId } = c.get("who")
    const { jobId } = await c.req.json()

    if (!isText(jobId) || !/^[a-f0-9-]{36}$/.test(jobId))
      return c.json({ error: "Invalid upload." }, 400)

    // Hide the pending reservation so cleanup disposes of its object and row.
    // Completed rows (upload_id NULL) are never touched; no row is still ok.
    await c.env.DB.prepare(
      "UPDATE clips SET deleting=1,expires=0 WHERE user_id=? AND job=? AND upload_id IS NOT NULL"
    )
      .bind(userId, jobId)
      .run()

    return c.json({ ok: true })
  })
}

export async function removeFile(env: HostedEnv, id: string) {
  await env.EDITS.delete(`edits/${id}`)
  await env.DB.prepare("DELETE FROM clips WHERE id=? AND deleting=1")
    .bind(id)
    .run()
}

export async function cleanup(env: HostedEnv) {
  const now = Date.now(),
    db = env.DB

  await db.batch(
    ["pairing_codes", "sessions", "imports", "obs_uploads"].map((table) =>
      db.prepare(`DELETE FROM ${table} WHERE expires<=?`).bind(now)
    )
  )

  // First delete rows hidden by an earlier run or a user delete, with their
  // objects. A row marked in this run is deleted by the next run (15 minutes
  // later), leaving in-flight PUTs time to finish and delete their own object.
  // The bucket's abort-incomplete lifecycle rule disposes of unfinished parts.
  const marked = await db
    .prepare("SELECT id FROM clips WHERE deleting=1 LIMIT 20")
    .all<{ id: string }>()

  if (marked.results.length) {
    await env.EDITS.delete(marked.results.map((row) => `edits/${row.id}`))
    await db.batch(
      marked.results.map((row) =>
        db.prepare("DELETE FROM clips WHERE id=? AND deleting=1").bind(row.id)
      )
    )
  }

  // Mark newly expired rows for the next run.
  await db
    .prepare(
      "UPDATE clips SET deleting=1 WHERE id IN (SELECT id FROM clips WHERE expires<=? AND deleting=0 LIMIT 20)"
    )
    .bind(now)
    .run()
}
