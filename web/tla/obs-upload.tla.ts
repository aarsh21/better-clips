// TLA-ts model of the Better Clips OBS -> YouTube resumable upload proxy.
//
// Sources transcribed (line numbers for this worktree):
//   web/worker/obs-upload.ts                 start / PUT upload handler
//   web/worker/identity.ts                   uploadAccess (refresh, invalid_grant)
//   web/worker/index.ts                      auth middleware, /obs/unpair
//   web/worker/uploads.ts                    cleanup of expired obs_uploads rows
//   web/migrations/0017_private_library.sql  obs_uploads ON DELETE CASCADE
//   src/library-upload.cpp                   OBS upload client
//   src/library-http.hpp                     permanent_http_error
//
// The worker imports hono via ./hosted, so the logic is transcribed with
// source citations instead of imported.
//
// State is flattened to primitive top-level variables (tla-ts 0.0.24's
// multi-worker state transfer corrupts object/array-valued states in this
// model). Logical state and the task's slot fields map as follows:
//   - row:     rowExists, rowFinalAttempted. session_enc version matching is
//              tracked by each slot's snap ("none" = snapshot no longer
//              current because another request checkpointed or the row was
//              deleted; "notFinal"/"final" = current snapshot, read
//              finalAttempted false/true). session.until freshness and Google
//              token acceptance always change together (tokenExpire, refresh
//              CAS), so both are googleTokenValid while the row exists.
//              expires is one day at /start and renewed on each checkpoint:
//              one day normally, one week once finalAttempted is set (Google's
//              resumable session lifetime). The model tracks the 24h expiry,
//              so cleanup can only delete a row before finalAttempted is set.
//   - slot:    pc, kind, snap, retry, lastGoogle, justify, reply.
//              kind === "final" gives final; retryFinal is kind final with a
//              snap of "final" (or rowFinalAttempted at putRead).
//              retry: "ok" (expired=false, 401 retry unused) or "blocked"
//              (session until passed, or the one 401 refresh-and-retry ran).
//              justify: "allowed" when this request flipped finalAttempted
//              false->true by CAS, or its probe just returned 308 with Range
//              == before; "none" otherwise (replaces flippedFinal /
//              probeCleared). reply combines reply kind, status and Range.
//   - google:  googleBytes (0..2), googleFinalized, googleTokenValid.
//   - obs:     obsStarted, obsOffset, obsQuery, obsUploaded, obsPermanent,
//              obsRetries.
//
// Bounds (scaled down):
//   - N = 2 chunks: chunk 0 ("first", bytes 0..half-1) and chunk 1 ("final").
//     googleBytes counts accepted chunks, 0..2.
//   - 2 worker request slots: slot 0 is the OBS's current request, slot 1 is
//     one lingering request the Worker still runs after OBS abandoned it.
//   - Each Google PUT can have its reply lost (boolean `lost`).
//   - OBS retries <= 3 (obsRetries capped at 3; new PUTs only while < 3).
//   - One device, one upload row (one clipId), one clip.
//
// Model assumption: a data PUT that reaches Google after finalization gets
// either the receipt or 400 (nondeterministic `fin`).

type SlotId = 0 | 1;

type Kind = "query" | "first" | "final";

type GoogleOutcome = "none" | "lost" | "308-empty" | "308-first" | "401" | "receipt" | "400";

type Snap = "none" | "notFinal" | "final";

type RetryMode = "ok" | "blocked"; // "blocked": expired snapshot or 401 retry already used

type Justify = "none" | "allowed"; // final data send justified (CAS flip or cleared probe)

type Reply =
  | "none"
  | "id"
  | "308-none"
  | "308-first"
  | "err-400"
  | "err-401"
  | "err-404"
  | "err-409"
  | "err-502";

// Program counter: one state per await boundary in the PUT handler.
type Pc =
  | "idle"
  | "read" // request allocated, putRead(r) next
  | "refresh" // checkpoint(expired) needs uploadAccess first (obs-upload.ts L220-223, L246-250)
  | "refresh-401" // 401 refresh-and-retry needs uploadAccess (L303-308)
  | "cas" // checkpoint(false): encrypt + CAS UPDATE (L227-243)
  | "cas-refresh" // checkpoint(true) after refresh (L220-243)
  | "cas-refresh-401" // checkpoint(true) in 401 retry (L304)
  | "send-probe" // transfer(true) entry put(true) (L282-284, L301, L307)
  | "send-data" // put(false) data PUT (L293)
  | "send-direct-probe" // final data 5xx/408 -> return put(true) (L295-296)
  | "wait-probe" // fetch in flight for put(true) (L252-263)
  | "wait-data"
  | "wait-direct-probe"
  | "decide-probe" // transfer decision after put(true) (L283-291)
  | "decide-data" // transfer decision after put(false) (L293-298)
  | "decide-direct-probe" // probe after 5xx/408 returned directly (L295-296)
  | "record" // receipt: atomic INSERT clips + DELETE obs_uploads (L323-347)
  | "replied"; // reply ready for OBS (active slot only)

// D1 row (obs_uploads).
let rowExists = false;
let rowFinalAttempted = false;

let device = true;
let clipRecorded = false;

// Google resumable upload state.
let googleBytes = 0; // 0..2 accepted chunks
let googleFinalized = false; // final chunk accepted; receipt exists
let googleTokenValid = true; // Google accepts the session access token; while the
// row exists this is also session.until > now (the two always change together)

// Worker request slots (slot 0 active OBS request, slot 1 lingering request).
let s0Pc: Pc = "idle";
let s0Kind: Kind = "query";
let s0Snap: Snap = "none";
let s0Retry: RetryMode = "ok";
let s0LastGoogle: GoogleOutcome = "none";
let s0Justify: Justify = "none";
let s0Reply: Reply = "none";

let s1Pc: Pc = "idle";
let s1Kind: Kind = "query";
let s1Snap: Snap = "none";
let s1Retry: RetryMode = "ok";
let s1LastGoogle: GoogleOutcome = "none";
let s1Justify: Justify = "none";
let s1Reply: Reply = "none";

let active = false; // slot0 holds the OBS's current request; slot1 is lingering

// OBS client state (library-upload.cpp).
let obsStarted = false;
let obsOffset = 0; // 0 = next chunk is first, 1 = next chunk is final
let obsQuery = false; // next PUT is bytes */size
let obsUploaded = false; // OBS received {id}
let obsPermanent = false; // session.permanent_failure (library-upload.cpp L61-65)
let obsRetries = 0; // 0..3 (real client allows 5, uploader.cpp L39; bound <= 3)

// --- slot field accessors (slots are primitives, so index them by hand) ---

const pcOf = (r: SlotId): Pc => (r === 0 ? s0Pc : s1Pc);

const setPc = (r: SlotId, v: Pc) => {
  if (r === 0) s0Pc = v;
  else s1Pc = v;
};

const kindOf = (r: SlotId): Kind => (r === 0 ? s0Kind : s1Kind);

const setKind = (r: SlotId, v: Kind) => {
  if (r === 0) s0Kind = v;
  else s1Kind = v;
};

const snapOf = (r: SlotId): Snap => (r === 0 ? s0Snap : s1Snap);

const setSnap = (r: SlotId, v: Snap) => {
  if (r === 0) s0Snap = v;
  else s1Snap = v;
};

const retryOf = (r: SlotId): RetryMode => (r === 0 ? s0Retry : s1Retry);

const setRetry = (r: SlotId, v: RetryMode) => {
  if (r === 0) s0Retry = v;
  else s1Retry = v;
};

const lastGoogleOf = (r: SlotId): GoogleOutcome => (r === 0 ? s0LastGoogle : s1LastGoogle);

const setLastGoogle = (r: SlotId, v: GoogleOutcome) => {
  if (r === 0) s0LastGoogle = v;
  else s1LastGoogle = v;
};

const justifyOf = (r: SlotId): Justify => (r === 0 ? s0Justify : s1Justify);

const setJustify = (r: SlotId, v: Justify) => {
  if (r === 0) s0Justify = v;
  else s1Justify = v;
};

const replyOf = (r: SlotId): Reply => (r === 0 ? s0Reply : s1Reply);

const setReply = (r: SlotId, v: Reply) => {
  if (r === 0) s0Reply = v;
  else s1Reply = v;
};

const clearSlot = (r: SlotId) => {
  setPc(r, "idle");
  setKind(r, "query");
  setSnap(r, "none");
  setRetry(r, "ok");
  setLastGoogle(r, "none");
  setJustify(r, "none");
  setReply(r, "none");
};

// Keep the lingering request in slot1 and slot0 free for the next OBS request.
const swapSlots = () => {
  const pc = s0Pc;
  s0Pc = s1Pc;
  s1Pc = pc;
  const kind = s0Kind;
  s0Kind = s1Kind;
  s1Kind = kind;
  const sn = s0Snap;
  s0Snap = s1Snap;
  s1Snap = sn;
  const rt = s0Retry;
  s0Retry = s1Retry;
  s1Retry = rt;
  const lg = s0LastGoogle;
  s0LastGoogle = s1LastGoogle;
  s1LastGoogle = lg;
  const ju = s0Justify;
  s0Justify = s1Justify;
  s1Justify = ju;
  const rp = s0Reply;
  s0Reply = s1Reply;
  s1Reply = rp;
};

const normalizeSlots = () => {
  if (!active && s1Pc === "idle" && s0Pc !== "idle") swapSlots();
};

// Hand a reply to OBS (active slot0) or drop it (lingering request).
const finishReply = (r: SlotId, reply: Reply) => {
  if (active && r === 0) {
    clearSlot(0);
    setPc(0, "replied");
    setReply(0, reply);
  } else {
    clearSlot(r);
    normalizeSlots();
  }
};

// OBS non-permanent failure: retry with query=true, offset 0, budget capped 3
// (library-upload.cpp L36, L46-48, L79).
const obsFail = () => {
  obsQuery = true;
  obsOffset = 0;
  obsRetries = obsRetries < 3 ? obsRetries + 1 : 3;
};

// Deleting the row (record, unpair, expireRow, invalid_grant cascade) also
// invalidates every slot's session_enc snapshot.
const clearRow = () => {
  rowExists = false;
  rowFinalAttempted = false;
  setSnap(0, "none");
  setSnap(1, "none");
};

// Terminal OBS outcome: no further PUTs, so retry/query/offset are irrelevant.
const obsDone = () => {
  obsOffset = 0;
  obsQuery = false;
  obsRetries = 0;
};

// Result handling after transfer() returns (obs-upload.ts L303-318).
const finishTransfer = (r: SlotId, lg: GoogleOutcome) => {
  // L303-308: one 401 refresh-and-retry, only when the snapshot was not expired.
  if (lg === "401") {
    if (retryOf(r) === "ok") {
      setPc(r, "refresh-401");
      setRetry(r, "blocked");
      setJustify(r, "none");
      setLastGoogle(r, "none");
    } else {
      // L318 uploadError(401) -> 502 pending (L34-56).
      finishReply(r, "err-502");
    }

    return;
  }

  // L310-314: 308 relays Range to OBS.
  if (lg === "308-empty") {
    finishReply(r, "308-none");

    return;
  }

  if (lg === "308-first") {
    finishReply(r, "308-first");

    return;
  }

  // L316-347: only a receipt reaches the record batch.
  if (lg === "receipt") {
    clearSlot(r);
    setPc(r, "record");

    return;
  }

  // L318 -> uploadError(c, status) (L34-56): 400 -> 400, lost/401 -> 502.
  finishReply(r, lg === "400" ? "err-400" : "err-502");
};

// POST /api/library/obs/upload/start (obs-upload.ts L59-160), one atomic action.
export const obsStart = (grant: "ok" | "invalid_grant") => {
  // L60, L83-85: one fresh upload for a paired device.
  if (obsStarted || obsPermanent || obsUploaded) return;

  if (!device) return;

  if (rowExists || clipRecorded) return;

  // L83-85 -> identity.ts L71-106 uploadAccess.
  if (grant === "invalid_grant") {
    // identity.ts L93-96 DELETE device, L78 401; library-http.hpp L10-13 401 permanent.
    device = false;
    obsStarted = true;
    obsPermanent = true;

    return;
  }

  // L90-129 resumable session; L131-154 INSERT obs_uploads with sealed session.
  rowExists = true;
  rowFinalAttempted = false;
  googleBytes = 0;
  googleFinalized = false;
  googleTokenValid = true;
  obsStarted = true;
  obsOffset = 0;
  obsQuery = false;
  obsUploaded = false;
  obsPermanent = false;
  obsRetries = 0;
  setSnap(0, "none");
  setSnap(1, "none");
};

// OBS sends its next PUT or consumes/abandons the active request (library-upload.cpp
// L79-149, plus connection failure L46-48).
export const obsNext = (lost: boolean) => {
  if (active) {
    if (lost) {
      // L46-48: status 0, not permanent (library-http.hpp L10-13).
      if (s0Pc === "replied") clearSlot(0);
      // otherwise slot0 keeps running as the lingering request.
      active = false;
      obsFail();
      normalizeSlots();

      return;
    }

    if (s0Pc !== "replied") return;

    // L117-149 reply handling.
    if (s0Reply === "id") {
      // L144-146 id matches -> session.uploaded = true.
      obsUploaded = true;
      obsDone();
    } else if (s0Reply === "308-none" || s0Reply === "308-first") {
      // L127-141: empty Range -> next 0; bytes=0-(half-1) -> next chunk 1.
      const next = s0Reply === "308-first" ? 1 : 0;

      // L134-135: a data PUT must advance exactly its chunk.
      if (!obsQuery && (next <= obsOffset || next > obsOffset + 1)) obsFail();
      // L136-140: offset = next; query = false; continue.
      else {
        obsOffset = next;
        obsQuery = false;
      }
    } else {
      // L142-143 failed_request(r).
      // L125-126: 404/410 permanent. library-http.hpp L10-13: every 4xx except
      // 408/409/429 is permanent; 400/401 -> permanent, 409/502 -> retry.
      if (s0Reply === "err-404" || s0Reply === "err-400" || s0Reply === "err-401") {
        obsPermanent = true;
        obsDone();
      } else obsFail();
    }

    clearSlot(0);
    active = false;
    normalizeSlots();

    return;
  }

  // !active: send the next PUT (library-upload.cpp L117-124).
  if (!obsStarted || obsUploaded || obsPermanent) return;

  if (obsRetries >= 3) return; // bound: OBS retries <= 3

  if (!device) {
    // index.ts L33-47: deleted device token -> 401 unpaired -> permanent.
    obsPermanent = true;
    obsDone();

    return;
  }

  if (s0Pc !== "idle") return; // both slots still lingering
  // L79, L118-122: query on resume/retry, else next chunk.
  const kind: Kind = obsQuery ? "query" : obsOffset === 0 ? "first" : "final";
  clearSlot(0);
  setPc(0, "read");
  setKind(0, kind);
  active = true;
};

// SELECT size,session_enc + decrypt (obs-upload.ts L167-213).
export const putRead = (r: SlotId) => {
  if (pcOf(r) !== "read") return;

  // L167-172 row missing -> L174-186 clips check.
  if (!rowExists) {
    if (clipRecorded) finishReply(r, "id");
    else finishReply(r, "err-404");

    return;
  }

  // L210-213: final = end === size-1 (query has end NaN -> false);
  // retryFinal = final && finalAttempted; expired = until <= now.
  const final = kindOf(r) === "final";
  const retryFinal = final && rowFinalAttempted;
  const expired = !googleTokenValid;
  setSnap(r, rowFinalAttempted ? "final" : "notFinal");
  setRetry(r, expired ? "blocked" : "ok");
  setJustify(r, "none");
  setLastGoogle(r, "none");

  // L246-250: if (expired || (final && !retryFinal)) checkpoint(expired).
  if (expired || (final && !retryFinal)) {
    setPc(r, expired ? "refresh" : "cas");
  } else {
    // L301: transfer(query || retryFinal).
    setPc(r, kindOf(r) === "query" || retryFinal ? "send-probe" : "send-data");
  }
};

// checkpoint(refresh) -> uploadAccess (obs-upload.ts L220-223, identity.ts L71-106).
export const refresh = (r: SlotId, grant: "ok" | "invalid_grant") => {
  const p = pcOf(r);

  if (p !== "refresh" && p !== "refresh-401") return;

  // identity.ts L76-82: SELECT refresh_enc; no device -> null.
  if (!device) {
    finishReply(r, "err-401");

    return;
  }

  // identity.ts L93-96 invalid_grant -> DELETE device; migration 0017 L30 cascade.
  if (grant === "invalid_grant") {
    device = false;
    clearRow();
    finishReply(r, "err-401");

    return;
  }

  // identity.ts L99-105 new token/until; continue to encrypt + CAS (L227-243).
  setPc(r, p === "refresh-401" ? "cas-refresh-401" : "cas-refresh");
};

// UPDATE obs_uploads SET session_enc=?,expires=? WHERE id=? AND device=? AND session_enc=?
// (obs-upload.ts L227-243). session_enc is re-encrypted on every checkpoint, so
// the CAS matches only while no other request replaced session_enc since this
// request read (or last wrote) it: snap is set at putRead and cleared on the
// other slot whenever a CAS succeeds. A successful CAS also renews expires: one
// week when session.finalAttempted is set, otherwise one day.
export const checkpointCAS = (r: SlotId) => {
  const p = pcOf(r);

  if (p !== "cas" && p !== "cas-refresh" && p !== "cas-refresh-401") return;

  const refreshed = p !== "cas";
  const from401 = p === "cas-refresh-401";

  // L235-242: 0 changed rows -> 409 pending.
  if (!rowExists || snapOf(r) === "none") {
    finishReply(r, "err-409");

    return;
  }

  // L227 if (final) session.finalAttempted = true; L228-240 new sealed session
  // and renewed expires. The CAS replaces session_enc, invalidating the other
  // slot's snapshot.
  const final = kindOf(r) === "final";
  const snappedFinal = snapOf(r) === "final";
  const flipped = final && !snappedFinal;
  setSnap(r === 0 ? 1 : 0, "none");
  rowExists = true;
  rowFinalAttempted = snappedFinal || final;

  // refreshed session has fresh until; otherwise old until is written back.
  if (refreshed) googleTokenValid = true;

  if (from401) {
    // L307: transfer(true) -> probe first; no further CAS, so canonicalize snapshots.
    const kind = kindOf(r);
    clearSlot(r);
    setPc(r, "send-probe");
    setKind(r, kind);
    setRetry(r, "blocked");
  } else {
    // L301: transfer(query || retryFinal).
    const probe = kindOf(r) === "query" || (final && snappedFinal);
    setPc(r, probe ? "send-probe" : "send-data");

    if (flipped) setJustify(r, "allowed");
    setLastGoogle(r, "none");

    // An expired snapshot never runs the 401 refresh-and-retry (L303), so its
    // session snapshot can no longer be used by another CAS.
    if (retryOf(r) === "blocked") setSnap(r, "none");
  }
};

// put(probe): fetch(session.url, PUT ...) (obs-upload.ts L252-263).
export const googleSend = (r: SlotId, probe: boolean) => {
  const p = pcOf(r);

  if (p === "send-probe" || p === "send-direct-probe") {
    if (!probe) return;
  } else if (p === "send-data") {
    if (probe) return;

    // L283-291: a query never sends data.
    if (kindOf(r) === "query") return;
  } else {
    return;
  }

  if (probe) {
    // probe bytes */size, empty body (L259, L262).
    setPc(r, p === "send-probe" ? "wait-probe" : "wait-direct-probe");
    setJustify(r, "none");
  } else {
    // data PUT with chunk body (L259-262).
    setPc(r, "wait-data");
  }
};

// Google's reply, or lost reply -> put returns {status:502} (L263-279).
export const googleReply = (r: SlotId, lost: boolean, fin: "receipt" | "400") => {
  const p = pcOf(r);

  if (p !== "wait-probe" && p !== "wait-data" && p !== "wait-direct-probe") return;
  const probe = p !== "wait-data";

  let outcome: GoogleOutcome;

  if (!googleTokenValid) {
    // L267-271: Google rejects token with 401; no bytes accepted.
    outcome = lost ? "lost" : "401";
  } else if (probe) {
    // Probe: receipt if finalized, else 308 with Range for accepted bytes.
    if (googleFinalized) outcome = lost ? "lost" : "receipt";
    else if (googleBytes === 0) outcome = lost ? "lost" : "308-empty";
    else outcome = lost ? "lost" : "308-first";
  } else if (googleFinalized) {
    // Data PUT after finalization: nondeterministic receipt or 400.
    outcome = lost ? "lost" : fin;
  } else if (kindOf(r) === "first") {
    // Non-final chunk accepted when Google has no bytes -> 308 Range half-1.
    if (googleBytes === 0) googleBytes = 1;
    outcome = lost ? "lost" : "308-first";
  } else if (kindOf(r) === "final") {
    // Final chunk accepted only when Google has chunk 0 -> finalized.
    if (googleBytes === 1) {
      googleBytes = 2;
      googleFinalized = true;
      outcome = lost ? "lost" : "receipt";
    } else {
      outcome = lost ? "lost" : "400";
    }
  } else {
    outcome = lost ? "lost" : "400";
  }

  // L274-279: receipt id validation assumed to pass.
  setPc(r, p === "wait-probe" ? "decide-probe" : p === "wait-data" ? "decide-data" : "decide-direct-probe");
  setLastGoogle(r, outcome);
};

// transfer(probe) decision (obs-upload.ts L282-299) and its result handling.
export const transfer = (r: SlotId) => {
  const p = pcOf(r);

  if (p !== "decide-probe" && p !== "decide-data" && p !== "decide-direct-probe") return;
  const lg = lastGoogleOf(r);

  if (p === "decide-probe") {
    // L283-291: progress = put(true); before = start ? bytes=0-(start-1) : null.
    // final (start=half) before == "308-first"; first (start=0) before == "308-empty".
    if (
      kindOf(r) === "query" ||
      (kindOf(r) === "final" ? lg !== "308-first" : lg !== "308-empty")
    ) {
      finishTransfer(r, lg);

      return;
    }

    // L293: probe confirmed none of this chunk accepted -> put(false) replay.
    setPc(r, "send-data");
    setJustify(r, "allowed");
    setLastGoogle(r, "none");

    return;
  }

  if (p === "decide-data" && kindOf(r) === "final" && lg === "lost") {
    // L293-298: final 5xx/408 -> return put(true) directly.
    // lost reply -> put {status:502} >= 500 (L265).
    setPc(r, "send-direct-probe");
    setJustify(r, "none");
    setLastGoogle(r, "none");

    return;
  }

  // L295-296: probe after 5xx/408 returned directly, never replays.
  finishTransfer(r, lg);
};

// Atomic db.batch: INSERT clips ... SELECT FROM obs_uploads; DELETE obs_uploads
// (obs-upload.ts L323-349).
export const record = (r: SlotId) => {
  if (pcOf(r) !== "record") return;

  if (rowExists) {
    clipRecorded = true;
    clearRow();
    finishReply(r, "id");
  } else {
    // INSERT ... SELECT inserted nothing -> 409 pending (L349).
    finishReply(r, "err-409");
  }
};

// Worker request disappears at an await boundary (obs-upload.ts L217-218).
export const crash = (r: SlotId) => {
  const p = pcOf(r);

  if (p === "idle" || p === "replied") return;
  clearSlot(r);

  if (active && r === 0) {
    // OBS sees connection failure (status 0) -> non-permanent (L46-48).
    active = false;
    obsFail();
  }

  normalizeSlots();
};

// POST /api/library/obs/unpair (index.ts L87-93); migration 0017 L30 cascade.
export const unpair = () => {
  if (!device) return;
  device = false;

  if (rowExists) clearRow();
};

// cleanup cron (uploads.ts L221-229): DELETE FROM obs_uploads WHERE expires<=?.
// /start sets expires to now + one day (obs-upload.ts L152). A checkpoint renews
// it to one day, or to one week once session.finalAttempted is set
// (obs-upload.ts L227-240). Modelled as time passing the row's 24h expiry; a
// finalized row's one-week expiry matches Google's session lifetime and is
// outside the modelled 24h window.
export const expireRow = () => {
  if (!rowExists || rowFinalAttempted) return;
  clearRow();
};

// Session access token expires: Google rejects it (401) and session.until passes
// (obs-upload.ts L213, L258).
export const tokenExpire = () => {
  if (!googleTokenValid && !rowExists) return;
  googleTokenValid = false;
};

// O1: final chunk data reaches Google only if this request flipped finalAttempted
// false->true by CAS (L227, L235-243) or its probe just returned 308 with Range
// == before (L283-291).
const finalSendUnjustified = (r: SlotId) =>
  kindOf(r) === "final" &&
  (pcOf(r) === "wait-data" || pcOf(r) === "decide-data") &&
  justifyOf(r) === "none";

export const o1ProbeBeforeReplay = () => !finalSendUnjustified(0) && !finalSendUnjustified(1);

// O2: while the row exists finalAttempted never returns to false.
/** @always */
export const o2FinalAttemptedSticky = (before: { rowExists: boolean; rowFinalAttempted: boolean }) =>
  !(before.rowExists && before.rowFinalAttempted && rowExists && !rowFinalAttempted);

// O3: clip row exists only if Google finalized.
export const o3ClipOnlyIfFinalized = () => !clipRecorded || googleFinalized;

// O4: {id} reply implies clip row exists.
const hasIdReply = (r: SlotId) => pcOf(r) === "replied" && replyOf(r) === "id";

export const o4IdReplyImpliesClip = () =>
  (!obsUploaded || clipRecorded) && (!hasIdReply(0) || clipRecorded) && (!hasIdReply(1) || clipRecorded);

// O5: OBS never left in permanent error while Google finalized and device still paired.
export const o5NoPermanentWithFinalizedPaired = () =>
  !(obsPermanent && googleFinalized && device);
