import { Hono } from "hono"
import {
  hostedRoutes,
  sha256,
  signedIn,
  type HostedEnv,
  type Library,
  type SignedIn,
} from "./hosted"
import { identityRoutes } from "./identity"
import { eligibleOriginal, importRoutes, importService } from "./import"
import { obsUploadRoutes } from "./obs-upload"
import { cleanup, removeFile, uploadRoutes, validTitle } from "./uploads"

const app = new Hono<Library>()

app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "private, no-store")
  c.header("Referrer-Policy", "no-referrer")

  return next()
})

identityRoutes(app)

app.use("/api/*", async (c, next) => {
  const auth = c.req.header("authorization")

  if (auth || c.req.path.startsWith("/api/library/obs/")) {
    // Devices can only send clips and manage their own pairing.
    const token = /^Bearer (\S+)$/i.exec(auth ?? "")?.[1]

    const who =
      token &&
      c.req.path.startsWith("/api/library/obs/") &&
      (await c.env.DB.prepare(
        `UPDATE devices SET last_seen=? WHERE token_hash=?
        RETURNING id AS device,user_id AS userId,(SELECT email FROM users WHERE users.id=devices.user_id) AS email`
      )
        .bind(Date.now(), await sha256(token))
        .first<SignedIn>())

    if (!who)
      return c.json(
        { reason: "unpaired", error: "Pair OBS with Better Clips again." },
        401
      )
    c.set("who", who)

    return next()
  }

  const who = await signedIn(c)

  if (!who) return c.json({ error: "Not signed in", auth: "google" }, 401)
  c.set("who", who)
  c.header("x-clips-account", who.userId)

  if (!["GET", "HEAD"].includes(c.req.method)) {
    if (c.req.header("origin") !== new URL(c.req.url).origin)
      return c.json({ error: "Untrusted origin" }, 403)

    if (c.req.header("x-clips-account") !== who.userId)
      return c.json(
        { error: "Check your account and reload.", account: "changed" },
        409
      )
  }

  return next()
})

hostedRoutes(app)

obsUploadRoutes(app)

uploadRoutes(app)

importRoutes(app)

app.get("/api/library/obs/status", (c) => {
  const { userId, email } = c.get("who")

  return c.json({ accountId: userId, email })
})

app.post("/api/library/obs/unpair", async (c) => {
  await c.env.DB.prepare("DELETE FROM devices WHERE id=?")
    .bind(c.get("who").device!)
    .run()

  return c.json({ unpaired: true })
})

app.delete("/api/library/devices/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM devices WHERE id=? AND user_id=?")
    .bind(c.req.param("id"), c.get("who").userId)
    .run()

  return c.json({ unpaired: true })
})

const visible = "user_id=? AND upload_id IS NULL AND deleting=0"

app.get("/api/me", async (c) => {
  const { userId, email } = c.get("who")
  const db = c.env.DB

  const [devices, clipCount] = await Promise.all([
    db
      .prepare(
        "SELECT id,last_seen AS lastSeen FROM devices WHERE user_id=? ORDER BY last_seen DESC"
      )
      .bind(userId)
      .all(),
    db
      .prepare(`SELECT count(*) AS n FROM clips WHERE ${visible}`)
      .bind(userId)
      .first("n"),
  ])

  return c.json({
    email,
    devices: devices.results,
    clipCount,
    importsEnabled: !!importService(c.env),
  })
})

const select = `SELECT id,videoId,title,description,category,recordedAt,uploaded,durationSeconds,privacy,madeForKids,
  CASE WHEN ${eligibleOriginal} THEN ? ELSE 0 END AS autoImport FROM clips WHERE ${visible}`

app.get("/api/clips", async (c) => {
  const user = c.get("who").userId

  const [clips, returning] = await Promise.all([
    c.env.DB.prepare(`${select} ORDER BY recordedAt DESC`)
      .bind(Number(!!importService(c.env)), user)
      .all(),
    c.env.DB.prepare("SELECT had_clips FROM users WHERE id=?")
      .bind(user)
      .first("had_clips"),
  ])

  return c.json({ clips: clips.results, returning: !!returning })
})

app.get("/api/clips/:id", async (c) => {
  const user = c.get("who").userId,
    id = c.req.param("id")

  const clip = await c.env.DB.prepare(`${select} AND id=?`)
    .bind(Number(!!importService(c.env)), user, id)
    .first()

  if (clip) return c.json(clip)

  const source = await c.env.DB.prepare(
    "SELECT videoId,proof FROM imports WHERE user_id=? AND id=? AND expires>?"
  )
    .bind(user, id, Date.now())
    .first()

  if (!source || !importService(c.env))
    return c.json({ error: "Clip not found or import expired." }, 404)
  const now = new Date().toISOString()

  return c.json({
    ...source,
    id,
    title: "YouTube clip",
    description: "",
    category: "",
    recordedAt: now,
    uploaded: now,
    durationSeconds: null,
    privacy: null,
    madeForKids: 0,
    autoImport: 1,
  })
})

app.patch("/api/clips/:id", async (c) => {
  const { title } = await c.req.json()

  if (!validTitle(title))
    return c.json({ error: "Enter a title up to 100 characters." }, 400)

  const result = await c.env.DB.prepare(
    `UPDATE clips SET title=? WHERE ${visible} AND id=?`
  )
    .bind(title.trim(), c.get("who").userId, c.req.param("id"))
    .run()

  return result.meta.changes
    ? c.json({ ok: true })
    : c.json({ error: "Clip unavailable." }, 404)
})

app.delete("/api/clips/:id", async (c) => {
  const id = c.req.param("id")
  const user = c.get("who").userId

  const removed = await c.env.DB.prepare(
    `DELETE FROM clips WHERE ${visible} AND id=? AND videoId IS NOT NULL`
  )
    .bind(user, id)
    .run()

  if (removed.meta.changes) return c.json({ ok: true })

  // Hide the row first. Cleanup retries if storage is unavailable.
  const result = await c.env.DB.prepare(
    `UPDATE clips SET deleting=1,expires=0 WHERE ${visible} AND id=? AND videoId IS NULL`
  )
    .bind(c.get("who").userId, id)
    .run()

  if (!result.meta.changes) return c.json({ error: "Clip unavailable." }, 404)

  await removeFile(c.env, id)

  return c.json({ ok: true })
})

app.get("/api/clips/:id/media", async (c) => {
  const id = c.req.param("id")

  const size = await c.env.DB.prepare(
    `SELECT size FROM clips WHERE ${visible} AND id=? AND videoId IS NULL`
  )
    .bind(c.get("who").userId, id)
    .first<number>("size")

  if (!size) return c.json({ error: "Clip unavailable." }, 404)
  const range = c.req.header("range")
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)

  const offset = Number(match?.[1] ?? 0),
    end = Math.min(size - 1, Number(match?.[2] || size - 1))

  if (range && (!match || offset > end)) {
    c.header("Content-Range", `bytes */${size}`)

    return c.body(null, 416)
  }

  const length = end - offset + 1

  const file = await c.env.EDITS.get(`edits/${id}`, {
    range: { offset, length },
  })

  if (!file) return c.json({ error: "Clip unavailable." }, 404)
  c.header("Content-Type", "video/mp4")
  c.header("X-Content-Type-Options", "nosniff")
  c.header("Content-Security-Policy", "default-src 'none'; sandbox")
  c.header("Cross-Origin-Resource-Policy", "same-origin")
  c.header("Accept-Ranges", "bytes")
  c.header("Content-Length", String(length))

  if (range) c.header("Content-Range", `bytes ${offset}-${end}/${size}`)

  return c.body(file.body, range ? 206 : 200)
})

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404))

app.onError((err, c) => {
  if (err instanceof SyntaxError)
    return c.json({ error: "Invalid request." }, 400)
  console.error(err.name)

  return c.json({ error: "Could not complete the request." }, 500)
})

export default {
  fetch: app.fetch,
  scheduled: (_event, env, ctx) => ctx.waitUntil(cleanup(env)),
} satisfies ExportedHandler<HostedEnv>
