// Read production configuration only. Never print provider responses or tokens.
import { readdir } from "node:fs/promises"
import wrangler from "wrangler"

const config = wrangler.unstable_readConfig({ config: "wrangler.app.jsonc" })
const db = config.d1_databases.find((d) => d.binding === "DB")
const bucket = config.r2_buckets.find((b) => b.binding === "EDITS")
const token = process.env.CLOUDFLARE_API_TOKEN

async function cloudflare(path, sql) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${config.account_id}/${path}`,
    {
      method: sql ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: sql ? JSON.stringify({ sql }) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }
  )

  const data = await response.json()

  // R2 reports a bucket with no CORS policy as NoSuchCORSConfiguration.
  if (
    path.endsWith("/cors") &&
    response.status === 404 &&
    data.errors?.length === 1 &&
    data.errors[0].code === 10059
  )
    return { rules: [] }

  if (!response.ok || !data.success) throw new Error(`HTTP ${response.status}`)

  return data.result
}

async function check(label, verify) {
  try {
    const issue = await verify()

    if (!issue) return console.log(`OK: ${label}`)
    console.error(`Blocked: ${label}: ${issue}`)
  } catch (error) {
    const status = /^HTTP \d+$/.test(error.message) ? ` (${error.message})` : ""
    console.error(`Blocked: could not verify ${label}${status}`)
  }

  process.exitCode = 1
}

if (!token) {
  console.error("Set CLOUDFLARE_API_TOKEN for the production checks.")
  process.exitCode = 1
} else {
  await check("D1 migrations", async () => {
    const [query] = await cloudflare(
      `d1/database/${db.database_id}/query`,
      "SELECT name FROM d1_migrations ORDER BY id"
    )

    const expected = (await readdir(db.migrations_dir))
      .filter((s) => s.endsWith(".sql"))
      .sort()

    const actual = query.results.map((row) => row.name)

    if (!query.success || !expected.length || actual.join() !== expected.join())
      return "Check migration history against the release before deploying."
  })
  await check("Worker secrets", async () => {
    const secrets = await cloudflare(`workers/scripts/${config.name}/secrets`)
    const names = new Set(secrets.map((entry) => entry.name))
    const required = ["CREDS_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]
    const missing = required.filter((name) => !names.has(name))

    if (missing.length) return `Missing ${missing.join(", ")}`

    if (names.has("GOOGLE_OAUTH")) return "Remove the test identity provider."

    if (
      !names.has("YOUTUBE_IMPORT_ORIGIN") &&
      !names.has("YOUTUBE_IMPORT_SECRET")
    )
      return

    if (
      !names.has("YOUTUBE_IMPORT_ORIGIN") ||
      !names.has("YOUTUBE_IMPORT_SECRET")
    )
      return "Set both importer secrets or remove both."
    await check("Importer readiness", async () => {
      const { YOUTUBE_IMPORT_ORIGIN: origin, YOUTUBE_IMPORT_SECRET: secret } =
        process.env

      if (
        !origin ||
        !/^[!-~]{32,}$/.test(secret ?? "") ||
        !origin.startsWith("https://") ||
        new URL(origin).origin !== origin
      )
        return "Supply the production HTTPS origin and shared secret for the check."

      const response = await fetch(`${origin}/ready`, {
        headers: { Authorization: `Bearer ${secret}` },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      })

      if (response.status !== 204)
        return `Readiness check returned HTTP ${response.status}`
    })
  })
  const r2 = `r2/buckets/${bucket.bucket_name}`
  await check("Private R2 access", async () => {
    const [managed, custom, cors] = await Promise.all(
      ["domains/managed", "domains/custom", "cors"].map((path) =>
        cloudflare(`${r2}/${path}`)
      )
    )

    if (
      managed.enabled !== false ||
      custom.domains.some((d) => d.enabled !== false) ||
      cors.rules.length
    )
      return "Disable r2.dev, custom domains and CORS on the edits bucket."
  })
  await check("R2 edit retention", async () => {
    const { rules } = await cloudflare(`${r2}/lifecycle`)
    const active = rules.filter((rule) => rule.enabled)
    const prefix = (rule) => rule.conditions.prefix ?? ""

    if (
      active.some(
        (rule) =>
          rule.deleteObjectsTransition &&
          ("edits/".startsWith(prefix(rule)) ||
            prefix(rule).startsWith("edits/"))
      )
    )
      return "Remove expiration rules affecting completed edits."

    if (
      !active.some(
        (rule) =>
          "edits/".startsWith(prefix(rule)) &&
          rule.abortMultipartUploadsTransition?.condition.maxAge === 86400
      )
    )
      return "Abort unfinished edits after one day."
  })
}
