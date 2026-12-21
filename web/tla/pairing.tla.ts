// TLA-ts model of Better Clips pairing and device lifecycle.
//
// Sources verified in this worktree:
//   web/worker/identity.ts       connect L109-176, callback L177-301, exchange L302-344,
//                                uploadAccess L71-106
//   web/worker/index.ts          device auth middleware L26-51, unpair routes L87-101
//   web/worker/hosted.ts         signedIn L120-137, startSession L139-162
//   web/worker/obs-upload.ts     uploadAccess callers L73-76 and L211-214
//   web/migrations/0017_private_library.sql  users_by_subject L11, pairing_codes L18-21,
//                                devices L22-27
//
// Bounds / scaled-down constants:
//   - 2 Google subjects: "s1" and "s2".
//   - 1 browser with 2 tabs: tabs[0] and tabs[1] share browserUser (the session cookie).
//   - 2 OBS exchange request slots (exchanges[0..1]) and 2 device request slots (reqs[0..1]).
//     Each exchange slot creates at most one device row: slot 1 -> device1/d1 with token t1,
//     slot 2 -> device2/d2 with token t2. Re-pairing an OBS after unpair is outside these
//     bounds; the device table therefore has at most 2 rows and users at most 2 rows.
//   - Each tab runs at most one OAuth flow per run, so pairing_codes has at most two rows:
//     code1 (hash of tab 1's code c1) and code2 (hash of tab 2's code c2).
//   - Users start with one linked row u1(subject=s1) and one legacy row google:s2(subject=NULL)
//     so both branches of the upsert WHERE (subject IS NULL, subject=excluded.subject) are
//     reachable. Only subject mappings and device ownership are modeled; email/timestamps are
//     omitted.
//   - Time/expiry is assumed inside every window (flow cookie, pairing code, session), so
//     expiry checks are modeled as always passing. OAuth state/expiry checks are assumed to
//     match the tab's own flow; the shared clips_login cookie overwrite between tabs is not
//     modeled (each tab slot holds the decrypted Flow it read, which over-approximates
//     concurrent callbacks). Google failures (missing refresh token/scope, unverified email,
//     token/profile HTTP errors) abort before any DB write and are omitted. The callback's
//     signedIn await is captured atomically in connect/callbackValidate.
//
// Provenance fields that are not in the app schema:
//   - PairCode.expectedUser and Device.expectedUser record f.user captured at connect so D2
//     can be checked after the pairing code row is deleted.
//   - Device.code records which pairing code produced the row so D1 can be checked after
//     unpair/revoke.
//   - lastAuth records the latest successful device authentication so D4 can be checked.

type Subject = "s1" | "s2";

type UserId = "u1" | "google:s1" | "google:s2";

type ObsId = 1 | 2;

type FlowKind = "login" | "pair1" | "pair2";

type TabPc =
  | "idle"
  | "connected"
  | "validated"
  | "tokenExchanged"
  | "profiled"
  | "lookedUp"
  | "upserted"
  | "sessioned"
  | "done";

type CodeId = "c1" | "c2";

type DeviceId = "d1" | "d2";

type DeviceStatus = "active" | "unpaired" | "revoked";

type UserRow = { id: UserId; subject: Subject | null };

type TabSlot = {
  pc: TabPc;
  kind: FlowKind;
  fUser: UserId | null;
  sub: Subject | null;
  user: UserId | null;
};

type PairCode = { userId: UserId; challenge: ObsId; expectedUser: UserId | null };

type ExchangeA = { userId: UserId; expectedUser: UserId | null; code: CodeId };

type ExchangeSlot = { pc: "idle" | "deleted" | "done"; a: ExchangeA | null };

type Device = {
  userId: UserId;
  code: CodeId;
  expectedUser: UserId | null;
  status: DeviceStatus;
};

type ReqSlot = { pc: "idle" | "authed"; device: DeviceId | null };

// Pure helpers and state-update helpers (not exported, so not actions).
const googleId = (sub: Subject): UserId =>
  sub === "s1" ? "google:s1" : "google:s2";

const makeTab = (
  pc: TabPc,
  kind: FlowKind,
  fUser: UserId | null,
  sub: Subject | null,
  user: UserId | null
): TabSlot => ({ pc: pc, kind: kind, fUser: fUser, sub: sub, user: user });

const idleExchange = (): ExchangeSlot => ({ pc: "idle", a: null });
const idleReq = (): ReqSlot => ({ pc: "idle", device: null });

const makeDevice = (
  userId: UserId,
  code: CodeId,
  expectedUser: UserId | null,
  status: DeviceStatus
): Device => ({
  userId: userId,
  code: code,
  expectedUser: expectedUser,
  status: status,
});

const setTab = (tab: 1 | 2, next: TabSlot) => {
  tabs = tabs.map((s, i) => (i === tab - 1 ? next : s));
};

// identity.ts L195-196, L247-248, L259-260 and L264: flows that throw or finish return /apps/.
const finishTab = (tab: 1 | 2) => {
  setTab(tab, makeTab("done", "login", null, null, null));
};

// Advance a tab's pc while keeping the flow's kind/fUser and setting what it holds next.
const advanceTab = (
  tab: 1 | 2,
  pc: TabPc,
  sub: Subject | null,
  user: UserId | null
) => {
  const s = tabs[tab - 1];
  setTab(tab, makeTab(pc, s.kind, s.fUser, sub, user));
};

const setExchange = (slot: 1 | 2, next: ExchangeSlot) => {
  exchanges = exchanges.map((e, i) => (i === slot - 1 ? next : e));
};

const setReq = (slot: 1 | 2, next: ReqSlot) => {
  reqs = reqs.map((r, i) => (i === slot - 1 ? next : r));
};

// DELETE FROM devices WHERE id=? leaves no active row; lastAuth was an earlier event.
const setDeviceStatus = (id: DeviceId, status: DeviceStatus) => {
  if (id === "d1" && device1 !== null && device1.status === "active") {
    device1 = makeDevice(device1.userId, device1.code, device1.expectedUser, status);

    if (lastAuth === "d1") lastAuth = null;
  } else if (id === "d2" && device2 !== null && device2.status === "active") {
    device2 = makeDevice(device2.userId, device2.code, device2.expectedUser, status);

    if (lastAuth === "d2") lastAuth = null;
  }
};

// identity.ts L240-243: SELECT id FROM users WHERE subject=?. The model bound keeps users
// at two rows (u1 and google:s2), so the two rows are the only subjects to match.
const linkedId = (sub: Subject): UserId | null => {
  if (users[0].subject === sub) return users[0].id;

  if (users[1].subject === sub) return users[1].id;

  return null;
};

// identity.ts L250-260: INSERT ... ON CONFLICT(id) DO UPDATE ... WHERE users.subject IS NULL
// OR users.subject=excluded.subject; false models meta.changes=0 or the DB constraint throw
// from migration 0017 L11 users_by_subject.
const upsertUser = (user: UserId, sub: Subject): boolean => {
  if (users.some((u) => u.id !== user && u.subject === sub)) return false;
  const existing = users.find((u) => u.id === user);

  if (existing) {
    if (existing.subject !== null && existing.subject !== sub) return false;
    users = users.map((u) => (u.id === user ? { id: user, subject: sub } : u));
  } else {
    users = [...users, { id: user, subject: sub }];
  }

  return true;
};

// users table (web/migrations/0017_private_library.sql L10-16; L11 users_by_subject).
let users: UserRow[] = [
  { id: "u1", subject: "s1" },
  { id: "google:s2", subject: null },
];

// The single browser's current clips_sid session, as signedIn returns it (hosted.ts L120-137).
let browserUser: UserId | null = null;

// One in-flight OAuth flow per browser tab (2 tabs).
let tabs: TabSlot[] = [
  makeTab("idle", "login", null, null, null),
  makeTab("idle", "login", null, null, null),
];

// pairing_codes table (migration 0017 L18-21): one row per tab's code hash c1/c2.
let code1: PairCode | null = null;
let code2: PairCode | null = null;

// Two concurrent /obs/exchange request slots, each holding what DELETE ... RETURNING read.
let exchanges: ExchangeSlot[] = [idleExchange(), idleExchange()];

// devices table (migration 0017 L22-27): device1 (d1, token t1) and device2 (d2, token t2),
// including removed rows for provenance checks.
let device1: Device | null = null;
let device2: Device | null = null;

// Two OBS request slots holding the middleware's authenticated who (index.ts L33-48).
let reqs: ReqSlot[] = [idleReq(), idleReq()];

// Latest deviceRequest authentication (ghost variable for D4).
let lastAuth: DeviceId | null = null;

// identity.ts L109-176: GET /api/library/connect.
// Guard: each tab holds one flow slot; L139-147 builds the Flow cookie and L149-155 stores it.
// L122 reads signedIn(c); L142 sets f.user = port ? who.userId : "" (modeled as fUser).
// purpose validation L117-121 and OBS return address validation L127-137 are assumed valid.
export const connect = (tab: 1 | 2, kind: FlowKind) => {
  const slot = tabs[tab - 1];

  // Model bound: one in-flight flow per tab (the tab's OAuth cookie from L149-155).
  if (slot.pc !== "idle") return;
  // L142: login has port 0, so f.user is ""; pair has port > 0, so f.user is who?.userId ?? "".
  const fUser = kind === "login" ? null : browserUser;
  setTab(tab, makeTab("connected", kind, fUser, null, null));
};

// identity.ts L177-196: GET /api/youtube/callback.
// L180-193 reads/deletes the cookie and validates state/expiry (assumed valid here).
// Guard/check at L195-196: if f.user && (await signedIn(c))?.userId !== f.user, throw.
// L198-201 requires a code query param (assumed present).
export const callbackValidate = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // Model bound: only a tab with a connected flow reaches its callback.
  if (slot.pc !== "connected") return;

  if (slot.fUser !== null && browserUser !== slot.fUser) {
    // L195-196 throws "Your sign-in changed. Start again."; cookie was deleted at L182.
    finishTab(tab);

    return;
  }

  advanceTab(tab, "validated", null, null);
};

// identity.ts L203-218: awaits Google's token endpoint (L203-208).
// L210 requires access_token; L212-218 requires refresh_token and upload scope for pair
// (assumed granted). The issued token belongs to the Google account `sub`, which the
// separate profile step confirms.
export const tokenExchange = (tab: 1 | 2, sub: Subject) => {
  const slot = tabs[tab - 1];

  // Model boundary: token exchange runs after callback validation.
  if (slot.pc !== "validated") return;
  advanceTab(tab, "tokenExchanged", sub, null);
};

// identity.ts L223-238: awaits Google userinfo with the access token, then checks
// me.sub, me.email and me.email_verified (L237-238; assumed verified).
export const profile = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // Model boundary: profile runs after token exchange.
  if (slot.pc !== "tokenExchanged") return;

  // L237-238 requires a subject.
  if (slot.sub === null) return;
  advanceTab(tab, "profiled", slot.sub, null);
};

// identity.ts L240-248: SELECT id FROM users WHERE subject=? (L240-243),
// user = linked ?? google:${me.sub} (L245), and if (f.user && user !== f.user) throw (L247-248).
export const userLookup = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // Model boundary: user lookup runs after profile.
  if (slot.pc !== "profiled") return;

  if (slot.sub === null) return;
  const sub = slot.sub;
  const linked = linkedId(sub);
  const user = linked !== null ? linked : googleId(sub);

  if (slot.fUser !== null && user !== slot.fUser) {
    // L247-248 throws "Choose the same account as your library." Flow ends.
    finishTab(tab);

    return;
  }

  advanceTab(tab, "lookedUp", sub, user);
};

// identity.ts L250-260: INSERT INTO users ... ON CONFLICT(id) DO UPDATE
// SET email=excluded.email,subject=excluded.subject
// WHERE users.subject IS NULL OR users.subject=excluded.subject (L250-257).
// L259-260 throws if update.meta.changes is 0. Migration 0017 L11 users_by_subject
// makes a duplicate non-null subject fail at the DB.
export const userUpsert = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // Model boundary: upsert runs after userLookup; slot.user is the id read/computed there.
  if (slot.pc !== "lookedUp") return;

  if (slot.user === null || slot.sub === null) return;

  if (!upsertUser(slot.user, slot.sub)) {
    // L259-260 throws "Choose the account linked to this library."
    finishTab(tab);

    return;
  }

  advanceTab(tab, "upserted", slot.sub, slot.user);
};

// identity.ts L262 calls hosted.ts L139-162 startSession when !f.user:
// batch DELETE expired sessions + INSERT session (L144-153) and setCookie (L155-161).
// L264: login flows return /apps/ after this; pair flows continue to insert a code.
export const startSession = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // Model boundary: startSession runs after userUpsert.
  if (slot.pc !== "upserted") return;

  // L262: if (!f.user) await startSession(c, user) -- skipped when f.user is set.
  if (slot.fUser !== null) return;

  if (slot.user === null) return;
  browserUser = slot.user;

  if (slot.kind === "login") {
    // L264: if (!f.port) return c.redirect("/apps/") -- no pairing code.
    finishTab(tab);
  } else {
    advanceTab(tab, "sessioned", slot.sub, slot.user);
  }
};

// identity.ts L264-282: login returns /apps/ at L264; pair generates a code (L265) and
// INSERTs pairing_codes(hash,user_id,expires,challenge,refresh_enc) at L266-277.
// The callback redirects the code to the OBS localhost port at L279-282.
export const insertPairingCode = (tab: 1 | 2) => {
  const slot = tabs[tab - 1];

  // L264: login flows (port 0) never insert a pairing code.
  if (slot.kind === "login") return;

  if (slot.user === null) return;

  // Pair with f.user set skips startSession (L262) and inserts from "upserted";
  // pair with f.user empty runs startSession first and inserts from "sessioned".
  if (
    slot.pc !== "sessioned" &&
    !(slot.pc === "upserted" && slot.fUser !== null)
  )
    return;
  // L145/L274: f.challenge comes from the pair connect query (pair1/pair2).
  const challenge: ObsId = slot.kind === "pair1" ? 1 : 2;

  const row: PairCode = {
    userId: slot.user,
    challenge: challenge,
    expectedUser: slot.fUser,
  };

  // migration 0017 L18: pairing_codes.hash PRIMARY KEY; one flow per tab.
  if (tab === 1) {
    if (code1 !== null) return;
    code1 = row;
  } else {
    if (code2 !== null) return;
    code2 = row;
  }

  finishTab(tab);
};

// identity.ts L302-323: POST /api/library/obs/exchange.
// L309-310 validates the verifier format (assumed valid).
// L312-317 is the atomic DELETE FROM pairing_codes WHERE hash=? AND expires>?
// AND challenge=? RETURNING user_id,refresh_enc; L319-323 returns 401 if no row.
// One action = one atomic DELETE ... RETURNING; the slot holds what it read.
export const exchangeDelete = (slot: 1 | 2, obs: ObsId, code: CodeId) => {
  const ex = exchanges[slot - 1];

  // Model bound: one in-flight exchange request per slot.
  if (ex.pc !== "idle") return;
  // L314: hash=? (code) AND expires>? (assumed unexpired) AND challenge=? (sha256(verifier)=obs).
  const row = code === "c1" ? code1 : code2;

  // L319-323: no row -> 401, request ends with no state change.
  if (row === null || row.challenge !== obs) return;

  // L314: DELETE ... RETURNING removes exactly this row atomically.
  if (code === "c1") code1 = null;
  else code2 = null;
  setExchange(slot, {
    pc: "deleted",
    a: { userId: row.userId, expectedUser: row.expectedUser, code: code },
  });
};

// identity.ts L325-343: SELECT email FROM users WHERE id=? (L325-328, no effect on the
// invariants) then INSERT INTO devices(id,user_id,token_hash,last_seen,refresh_enc)
// at L330-341 with crypto.randomUUID() and the uploadToken from L307.
export const exchangeInsertDevice = (slot: 1 | 2) => {
  const ex = exchanges[slot - 1];

  // Model boundary: insert runs after the atomic delete/returning, before which another
  // actor can interleave (the SELECT email await at L325-328 is inside this step).
  if (ex.pc !== "deleted" || ex.a === null) return;
  const a = ex.a;

  // migration 0017 L22-27: devices.id PRIMARY KEY and token_hash UNIQUE; each slot inserts
  // at most once (pc becomes "done"), so slot 1 always uses d1/t1 and slot 2 d2/t2.
  if (slot === 1) {
    if (device1 !== null) return;
    device1 = makeDevice(a.userId, a.code, a.expectedUser, "active");
  } else {
    if (device2 !== null) return;
    device2 = makeDevice(a.userId, a.code, a.expectedUser, "active");
  }

  setExchange(slot, { pc: "done", a: null });
};

// index.ts L26-51: /api/* auth middleware. For Authorization or /api/library/obs/* paths,
// L31 extracts Bearer token, L33-41 runs UPDATE devices SET last_seen=? WHERE token_hash=?
// RETURNING id AS device,user_id AS userId,...; L43-47 returns 401 if no row; L48 sets who.
export const deviceRequest = (slot: 1 | 2) => {
  const req = reqs[slot - 1];

  // Model bound: one in-flight OBS request per slot.
  if (req.pc !== "idle") return;
  // L36-41: WHERE token_hash=? matches only a present device row (token t1 -> device1).
  const d = slot === 1 ? device1 : device2;

  // L43-47: no device -> 401 "unpaired", no state change.
  if (d === null || d.status !== "active") return;
  // L37-38 RETURNING id,user_id: the request slot holds what the middleware read.
  const id: DeviceId = slot === 1 ? "d1" : "d2";
  setReq(slot, { pc: "authed", device: id });
  lastAuth = id;
};

// index.ts L87-93: POST /api/library/obs/unpair, after middleware L29-48 authenticated the
// device. L88-90 DELETE FROM devices WHERE id=? using c.get("who").device (captured in reqs).
export const unpair = (slot: 1 | 2) => {
  const req = reqs[slot - 1];

  // Model boundary: route handler runs after middleware set who.
  if (req.pc !== "authed" || req.device === null) return;
  setDeviceStatus(req.device, "unpaired");
  // L92: request completes; another request can start.
  setReq(slot, idleReq());
};

// index.ts L95-101: DELETE /api/library/devices/:id, browser-authenticated by signedIn
// middleware L53-57. L96-98 DELETE FROM devices WHERE id=? AND user_id=?.
export const unpairFromBrowser = (target: 1 | 2) => {
  // L53-57: browser session must be signed in.
  if (browserUser === null) return;
  const d = target === 1 ? device1 : device2;

  // L96-98: id=? AND user_id=? must match the signed-in browser user.
  if (d === null || d.status !== "active" || d.userId !== browserUser) return;
  setDeviceStatus(target === 1 ? "d1" : "d2", "unpaired");
};

// identity.ts L71-106 uploadAccess(env, device), called by obs-upload.ts L73-76 and L211-214
// with the middleware's who.device. L76-80 SELECT refresh_enc FROM devices WHERE id=?;
// L82 returns null when missing; L84-91 awaits Google's token endpoint; L93-96 on
// token.error === "invalid_grant" runs DELETE FROM devices WHERE id=?.
export const revoke = (slot: 1 | 2) => {
  const req = reqs[slot - 1];

  // Model boundary: uploadAccess is called from an authenticated OBS route.
  if (req.pc !== "authed" || req.device === null) return;
  // L76-82: if the device row is already gone, uploadAccess returns null without deleting.
  // L93-96: invalid_grant deletes the device row.
  setDeviceStatus(req.device, "revoked");
  setReq(slot, idleReq());
};

// Another browser tab completes a login for subject `sub`: identity.ts L240-262
// (lookup, upsert WHERE, startSession) and hosted.ts L139-162 (set session cookie).
// Modeled as one atomic step whose effect is to change the shared browser session.
export const loginOtherTab = (sub: Subject) => {
  // L240-245: SELECT id FROM users WHERE subject=?; user = linked ?? google:${sub}.
  const linked = linkedId(sub);
  const user = linked !== null ? linked : googleId(sub);

  // L250-260: same upsert WHERE and users_by_subject constraint as userUpsert.
  if (!upsertUser(user, sub)) return;
  // hosted.ts L155-161 sets clips_sid for the browser; other tabs share it.
  browserUser = user;
};

// D1: one pairing code produces at most one device (identity.ts L312-317 atomic DELETE
// ... RETURNING plus L330-341 INSERT devices; migration 0017 L18 pairing_codes.hash PK).
// At most one device per exchange slot, so two devices share a code iff both exist with
// the same provenance code.
export const D1 = () =>
  device1 === null || device2 === null || device1.code !== device2.code;

// D2: if the browser was signed in at connect, the device's user equals f.user
// (identity.ts L142 sets f.user, L195-196 rechecks signedIn, L247-248 checks user).
// expectedUser is copied from the pairing code row at exchangeDelete (identity.ts L314-317).
export const D2 = () =>
  (device1 === null ||
    device1.expectedUser === null ||
    device1.userId === device1.expectedUser) &&
  (device2 === null ||
    device2.expectedUser === null ||
    device2.userId === device2.expectedUser);

// D3: each subject maps to exactly one user row when mapped (no two rows share a
// non-null subject; migration 0017 L11 users_by_subject plus identity.ts L250-257
// upsert WHERE). The model bound keeps users at two rows.
export const D3 = () =>
  users.length <= 2 &&
  (users.length < 2 ||
    users[0].subject === null ||
    users[1].subject === null ||
    users[0].subject !== users[1].subject);

// D4: after unpair (index.ts L87-101) or revoke (identity.ts L93-96), no later request
// authenticates as that device (index.ts L33-41 device auth).
export const D4 = () => {
  if (lastAuth === null) return true;
  const d = lastAuth === "d1" ? device1 : device2;

  return d !== null && d.status === "active";
};
