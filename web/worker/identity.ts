import type { Context, Hono } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import {
  decrypt,
  encrypt,
  isText,
  local,
  randomToken,
  sha256,
  signedIn,
  startSession,
  type HostedEnv,
  type Library,
} from "./hosted"

const oauth = (env: HostedEnv) =>
  local(env.GOOGLE_OAUTH) ?? "https://oauth2.googleapis.com"

const callbackPath = "/api/youtube/callback"
const callback = (c: Context) => new URL(callbackPath, c.req.url).href

const cookie = "clips_login"
const path = "/api/library"
const uploadScope = "https://www.googleapis.com/auth/youtube.upload"

type Token = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  error?: string
}

type Flow = {
  state: string
  verifier: string
  user: string
  port: number
  obsState: string
  challenge: string
  expires: number
}

async function tokenRequest(
  env: HostedEnv,
  fields: Record<string, string>,
  deadline?: AbortSignal
) {
  const timeout = AbortSignal.timeout(15000)

  const res = await fetch(`${oauth(env)}/token`, {
    method: "POST",
    redirect: "manual",
    signal: deadline ? AbortSignal.any([deadline, timeout]) : timeout,
    body: new URLSearchParams({
      ...fields,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
    }),
  })

  // Google returns invalid_grant in a 400 response when access was revoked.
  if (!res.ok) {
    if (res.status === 400) return res.json<Token>()
    throw new Error("Google sign-in is unavailable. Try again.")
  }

  return res.json<Token>()
}

export async function uploadAccess(
  env: HostedEnv,
  device: string,
  deadline?: AbortSignal
) {
  const sealed = await env.DB.prepare(
    "SELECT refresh_enc FROM devices WHERE id=?"
  )
    .bind(device)
    .first<string>("refresh_enc")

  if (!sealed) return null

  const token = await tokenRequest(
    env,
    {
      grant_type: "refresh_token",
      refresh_token: await decrypt(env, sealed),
    },
    deadline
  )

  if (token.error === "invalid_grant") {
    await env.DB.prepare("DELETE FROM devices WHERE id=?").bind(device).run()

    return null
  }

  if (!token.access_token)
    throw new Error("Could not refresh YouTube upload access.")

  return {
    token: token.access_token,
    until: Date.now() + ((token.expires_in ?? 3600) - 60) * 1000,
  }
}

export function identityRoutes(app: Hono<Library>) {
  app.get(path + "/connect", async (c) => {
    const env: HostedEnv = c.env,
      q = c.req.query(),
      purpose = q.purpose

    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.CREDS_KEY)
      return c.redirect("/apps/?auth_error=Google+sign-in+is+not+configured")

    if (
      !["pair", "login"].includes(purpose) ||
      (purpose === "login" && q.obs_port !== undefined)
    )
      return c.json({ error: "Invalid purpose" }, 400)
    const who = purpose === "pair" ? await signedIn(c) : null

    const port = Number(q.obs_port ?? 0),
      obsState = q.obs_state ?? ""

    if (
      (purpose === "pair" ||
        q.obs_port !== undefined ||
        q.obs_state !== undefined) &&
      (!Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !/^[-\w]{1,256}$/.test(obsState) ||
        !/^[-\w]{43}$/.test(q.obs_challenge ?? ""))
    )
      return c.json({ error: "Invalid OBS return address" }, 400)

    const f: Flow = {
      state: randomToken(),
      verifier: randomToken(),
      user: port ? (who?.userId ?? "") : "",
      port,
      obsState,
      challenge: q.obs_challenge ?? "",
      expires: Date.now() + 600000,
    }

    setCookie(c, cookie, await encrypt(env, JSON.stringify(f)), {
      path: callbackPath,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      maxAge: 600,
    })

    const url = new URL(
      (local(env.GOOGLE_OAUTH) ?? "https://accounts.google.com") +
        "/o/oauth2/v2/auth"
    )

    url.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: callback(c),
      response_type: "code",
      state: f.state,
      scope: port ? `openid email ${uploadScope}` : "openid email",
      prompt: port ? "select_account consent" : "select_account",
      code_challenge: await sha256(f.verifier),
      code_challenge_method: "S256",
    }).toString()

    if (port) url.searchParams.set("access_type", "offline")

    return c.redirect(url.href)
  })
  app.get(callbackPath, async (c) => {
    const env: HostedEnv = c.env,
      db = env.DB!,
      sealed = getCookie(c, cookie)

    deleteCookie(c, cookie, { path: callbackPath, secure: true })
    let validated: Flow | undefined
    let error = "server_error"

    try {
      const f: Flow = JSON.parse(
        await decrypt(env, sealed ?? "").catch(() => "null")
      )

      if (!f || f.state !== c.req.query("state") || Date.now() > f.expires)
        throw new Error("Sign-in expired. Try again.")
      validated = f

      if (f.user && (await signedIn(c))?.userId !== f.user)
        throw new Error("Your sign-in changed. Start again.")

      if (!c.req.query("code")) {
        error = "access_denied"
        throw new Error("Google sign-in was cancelled.")
      }

      const t = await tokenRequest(env, {
        code: c.req.query("code")!,
        grant_type: "authorization_code",
        code_verifier: f.verifier,
        redirect_uri: callback(c),
      })

      if (!t.access_token) throw new Error("Google sign-in failed. Try again.")

      if (
        f.port &&
        (!t.refresh_token || !t.scope?.split(" ").includes(uploadScope))
      )
        throw new Error(
          "Allow YouTube uploads to pair OBS. Your dashboard works without this permission."
        )

      const origin =
        local(env.GOOGLE_OAUTH) ?? "https://openidconnect.googleapis.com"

      const profile = await fetch(`${origin}/v1/userinfo`, {
        headers: { authorization: `Bearer ${t.access_token}` },
        signal: AbortSignal.timeout(15000),
        redirect: "manual",
      })

      if (!profile.ok) throw new Error("Couldn’t confirm your Google account.")

      const me = await profile.json<{
        sub: string
        email: string
        email_verified: boolean
      }>()

      if (!me.sub || !me.email || !me.email_verified)
        throw new Error("Choose a verified Google account.")

      const linked = await db
        .prepare("SELECT id FROM users WHERE subject=?")
        .bind(me.sub)
        .first<string>("id")

      const user = linked ?? `google:${me.sub}`

      if (f.user && user !== f.user)
        throw new Error("Choose the same account as your library.")

      const update = await db
        .prepare(
          `INSERT INTO users(id,email,subject,created) VALUES(?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET email=excluded.email,subject=excluded.subject
        WHERE users.subject IS NULL OR users.subject=excluded.subject`
        )
        .bind(user, me.email, me.sub, Date.now())
        .run()

      if (!update.meta.changes)
        throw new Error("Choose the account linked to this library.")

      if (!f.user) await startSession(c, user)

      if (!f.port) return c.redirect("/apps/")
      const code = randomToken()
      await db
        .prepare(
          "INSERT INTO pairing_codes(hash,user_id,expires,challenge,refresh_enc) VALUES(?,?,?,?,?)"
        )
        .bind(
          await sha256(code),
          user,
          Date.now() + 300000,
          f.challenge,
          await encrypt(env, t.refresh_token!)
        )
        .run()

      return c.redirect(
        `http://127.0.0.1:${f.port}/callback?` +
          new URLSearchParams({ state: f.obsState, code })
      )
    } catch (err) {
      const description =
        err instanceof Error && !err.message.includes("D1_")
          ? err.message
          : "Google sign-in failed. Try again."

      if (validated?.port)
        return c.redirect(
          `http://127.0.0.1:${validated.port}/callback?` +
            new URLSearchParams({
              state: validated.obsState,
              error,
              error_description: description,
            })
        )

      return c.redirect("/apps/?auth_error=" + encodeURIComponent(description))
    }
  })
  app.post(path + "/obs/exchange", async (c) => {
    const env: HostedEnv = c.env

    const db = env.DB!,
      { code, verifier } = await c.req.json(),
      uploadToken = randomToken()

    if (!isText(verifier) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
      return c.json({ error: "Invalid pairing verifier" }, 401)

    const a = await db
      .prepare(
        "DELETE FROM pairing_codes WHERE hash=? AND expires>? AND challenge=? RETURNING user_id,refresh_enc"
      )
      .bind(await sha256(String(code)), Date.now(), await sha256(verifier))
      .first<{ user_id: string; refresh_enc: string }>()

    if (!a)
      return c.json(
        { error: "The connection code expired or was already used." },
        401
      )

    const email = await db
      .prepare("SELECT email FROM users WHERE id=?")
      .bind(a.user_id)
      .first<string>("email")

    await db
      .prepare(
        "INSERT INTO devices(id,user_id,token_hash,last_seen,refresh_enc) VALUES(?,?,?,?,?)"
      )
      .bind(
        crypto.randomUUID(),
        a.user_id,
        await sha256(uploadToken),
        Date.now(),
        a.refresh_enc
      )
      .run()

    return c.json({ accountId: a.user_id, email, uploadToken })
  })
}
