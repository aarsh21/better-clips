import type { Hono } from "hono"
import { isText, local, type HostedEnv, type Library } from "./hosted"

export const eligibleOriginal =
  "videoId IS NOT NULL AND channelId IS NOT NULL AND privacy IN ('public','unlisted') AND madeForKids=0 AND deleting=0"

export function importService(env: HostedEnv) {
  const origin = env.YOUTUBE_IMPORT_ORIGIN
  const secret = env.YOUTUBE_IMPORT_SECRET

  if (
    !origin ||
    !secret ||
    !/^[!-~]{32,}$/.test(secret) ||
    !URL.canParse(origin)
  )
    return null
  const url = new URL(origin)

  if (url.origin !== origin || (url.protocol !== "https:" && !local(origin)))
    return null

  return { url: `${origin}/import`, secret }
}

export function importRoutes(app: Hono<Library>) {
  app.post("/api/library/import", async (c) => {
    if (!importService(c.env))
      return c.json({ error: "YouTube import is unavailable." }, 503)
    const { videoId, permitted } = await c.req.json()

    if (!isText(videoId) || !/^[-\w]{11}$/.test(videoId) || permitted !== true)
      return c.json({ error: "Check the video and confirm permission." }, 400)
    const user = c.get("who").userId

    const result = await c.env.DB.prepare(
      `INSERT INTO imports(id,user_id,videoId,proof,expires)
      SELECT ?1,?2,?3,?4,?5 WHERE (SELECT count(*) FROM imports WHERE user_id=?2)<30
      OR EXISTS(SELECT 1 FROM imports WHERE user_id=?2 AND videoId=?3)
      ON CONFLICT(user_id,videoId) DO UPDATE SET expires=excluded.expires RETURNING id,proof`
    )
      .bind(
        crypto.randomUUID(),
        user,
        videoId,
        "better-clips:" + crypto.randomUUID().replaceAll("-", ""),
        Date.now() + 3600000
      )
      .first()

    return result
      ? c.json(result)
      : c.json({ error: "Too many video requests. Try again in an hour." }, 429)
  })
  app.post("/api/library/import/:id", async (c) => {
    const service = importService(c.env)

    if (!service)
      return c.json({ error: "YouTube import is unavailable." }, 503)

    const db = c.env.DB,
      user = c.get("who").userId

    type Source = {
      videoId: string
      proof: string | null
      channelId: string | null
    }

    const eligible = () =>
      db
        .prepare(
          `SELECT videoId,proof,NULL AS channelId FROM imports WHERE id=?1 AND user_id=?2 AND expires>?3
          UNION ALL SELECT videoId,NULL,channelId FROM clips WHERE id=?1 AND user_id=?2 AND ${eligibleOriginal}`
        )
        .bind(c.req.param("id"), user, Date.now())
        .first<Source>()

    const source = await eligible()

    if (!source)
      return c.json({ error: "Start a new import to verify this video." }, 404)
    const slot = Math.floor(Date.now() / 600_000)

    const budget = await db
      .prepare(
        `UPDATE users SET import_window=?1,
      import_count=CASE WHEN import_window=?1 THEN import_count+1 ELSE 1 END
      WHERE id=?2 AND (import_window<>?1 OR import_count<12)`
      )
      .bind(slot, user)
      .run()

    if (!budget.meta.changes)
      return c.json(
        { error: "Too many imports. Try again in 10 minutes." },
        429
      )

    const response = await fetch(service.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${service.secret}`,
        "content-type": "application/json",
        "accept-encoding": "identity",
      },
      body: JSON.stringify(
        source.channelId
          ? { videoId: source.videoId, channelId: source.channelId }
          : { videoId: source.videoId, proof: source.proof }
      ),
      redirect: "manual",
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)]),
    }).catch(() => null)

    if (!response)
      return c.json(
        { error: "The video importer couldn’t connect. Try again." },
        502
      )
    const size = Number(response.headers.get("content-length"))

    if (
      response.status !== 200 ||
      !response.body ||
      response.headers.get("content-type") !== "video/mp4" ||
      !Number.isSafeInteger(size) ||
      size < 12 ||
      size > 512 * 1024 * 1024
    ) {
      await response.body?.cancel()

      if (response.status === 413 || size > 512 * 1024 * 1024)
        return c.json(
          { error: "This video exceeds the 512 MiB editing limit." },
          413
        )

      if (response.status === 429)
        return c.json(
          { error: "The importer is busy. Try again shortly." },
          429
        )

      if (response.status === 422)
        return c.json(
          {
            error: source.channelId
              ? "YouTube may still be processing the replay. Wait a minute and retry, or choose your local MP4."
              : "Check the code is on its own line in the saved description and the video is public or unlisted. If it still won’t open, choose an MP4.",
          },
          422
        )

      return c.json(
        { error: "Couldn’t import this video. Try again or choose an MP4." },
        502
      )
    }

    const current = await eligible()

    if (
      current?.videoId !== source.videoId ||
      current.proof !== source.proof ||
      current.channelId !== source.channelId
    ) {
      await response.body.cancel()

      return c.json({ error: "Clip access changed. Reload the library." }, 409)
    }

    c.header("Content-Type", "video/mp4")
    c.header("Content-Length", String(size))
    c.header("X-Content-Type-Options", "nosniff")
    c.header("Cross-Origin-Resource-Policy", "same-origin")

    return c.body(response.body)
  })
}
