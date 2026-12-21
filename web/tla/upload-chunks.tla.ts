// Formal model of the edit-upload chunk protocol.
//
// Sources modelled (transcribed because web/worker/uploads.ts imports hono via
// ./hosted and cannot be imported by tla-ts):
//   web/worker/uploads.ts L161-252  PUT /api/library/upload/:id
//   web/worker/uploads.ts L300-334  cleanup()
//   web/src/lib/edit-upload.ts L284-364  sendExport()
//   web/src/lib/api.ts L140-170  checkedFetch() for PUT
//   web/worker/tests/filmcraft_local.py L338: lost final ACK, browser must probe
//
// Assumption (A1): Workers keep running a request after the client disconnects
// or the browser aborts its fetch (AbortSignal.timeout). This is why a timed-out
// request continues through its handler and can still mutate D1 and R2.
//
// Assumption (A3): cleanup() runs every 15 minutes, so a row marked deleting=1
// by cleanupMark is deleted by the next run's phase 1 (uploads.ts L310-325)
// only after any PUT that started before the mark has finished or crashed.
// cleanupR2 (phase 1's R2 delete) therefore runs only with no request slots
// active; a PUT started after the mark reads deleting=1 and returns 404 at putRead.
//
// Bounds: N = 3 chunks of equal size (file.size = 3 * chunk), up to 3 request
// slots in flight, failures bounded by the retry cap at L331 (0..3 retries, 4
// means the error was thrown), one client.
//
// Time is abstract: "expire" flips the row's expires<=now bit; there are no
// wall-clock values. Chunk offsets are counted in chunks (0..3), not bytes.

type SlotIndex = 0 | 1 | 2;

type Row = {
  exists: boolean; // a clips row with this id exists
  parts: 0 | 1 | 2 | 3; // length of clips.parts JSON array (0..N)
  uploadIdSet: boolean; // clips.upload_id IS NOT NULL
  deleting: boolean; // clips.deleting = 1
  expired: boolean; // clips.expires <= now
};

type R2 = {
  mpuParts: 0 | 1 | 2 | 3; // highest uploaded multipart part number
  mpuCompleted: boolean; // multipart upload completed (R2 rejects further parts)
  object: "none" | "complete"; // edits/<id> object exists and has size == file.size
  objectParts: "none" | "p1" | "p12" | "p123" | "p1231" | "p1232" | "p1233";
};

type CleanupPhase = "idle" | "r2" | "rows";

type PC =
  | "empty"
  | "read"
  | "head"
  | "body"
  | "checkpoint"
  | "complete"
  | "final"
  | "orphanDelete"
  | "done";

type Kind = "query" | "c0" | "c1" | "c2";

type Status = "none" | "200" | "308" | "400" | "404" | "409" | "410" | "500";

type Slot = {
  pc: PC;
  kind: Kind;
  readParts: 0 | 1 | 2 | 3; // row.parts snapshot at L170-175
  readUploadId: boolean; // row.upload_id snapshot at L170-175
  awaiting: boolean; // client is still waiting for this response
  status: Status; // response produced when pc === "done"
  next: 0 | 1 | 2 | 3; // 308 Range next offset in chunks
};

type Client = {
  offset: 0 | 1 | 2 | 3; // L300/L350: acknowledged bytes in chunks
  probe: boolean; // L301/L336/L351: send Content-Range bytes */size
  failures: 0 | 1 | 2 | 3 | 4; // L302/L331
  outcome: "running" | "done" | "error";
};

const emptySlot = (): Slot => ({
  pc: "empty",
  kind: "query",
  readParts: 0,
  readUploadId: false,
  awaiting: false,
  status: "none",
  next: 0,
});

// Initial state: the row was created by POST /start (L118-159) with upload_id set,
// parts='[]', expires = now + day, deleting=0; R2 has an empty MPU.
let row: Row = {
  exists: true,
  parts: 0,
  uploadIdSet: true,
  deleting: false,
  expired: false,
};

const r2: R2 = {
  mpuParts: 0,
  mpuCompleted: false,
  object: "none",
  objectParts: "none",
};

let cleanupPhase: CleanupPhase = "idle";

const slots: Slot[] = [emptySlot(), emptySlot(), emptySlot()];

// L300-302: offset=0, probe=resume (false for a fresh upload), failures=0.
const client: Client = {
  offset: 0,
  probe: false,
  failures: 0,
  outcome: "running",
};

function anyAwaiting(): boolean {
  return slots[0].awaiting || slots[1].awaiting || slots[2].awaiting;
}

function noRequests(): boolean {
  return (
    slots[0].pc === "empty" &&
    slots[1].pc === "empty" &&
    slots[2].pc === "empty"
  );
}

// L328-337: a response is ready. If the client is still waiting, keep the
// response in the slot for clientReceive; otherwise the abandoned response is
// discarded and the server slot is free again.
function respond(r: SlotIndex, status: Status, next: 0 | 1 | 2 | 3) {
  if (slots[r].awaiting) {
    slots[r] = {
      pc: "done",
      kind: "query",
      readParts: 0,
      readUploadId: false,
      awaiting: true,
      status: status,
      next: next,
    };
  } else {
    slots[r] = emptySlot();
  }
}

// L330-337: if (++failures > 3) throw; else probe = true; continue.
// L323/L326: a network failure/TimeoutError is caught and treated as null.
function applyFailure() {
  client.failures = client.failures + 1;

  if (client.failures > 3) {
    client.outcome = "error";
  } else {
    client.probe = true;
  }
}

// ---------------------------------------------------------------------------
// Client actions (web/src/lib/edit-upload.ts L284-364)
// ---------------------------------------------------------------------------

// edit-upload.ts L304-321: sendExport begins the next PUT. Guard: loop is
// running, no fetch is currently awaited, slot r is free, and there is a next
// request to send (probe, or a chunk below file.size = 3 chunks).
export const clientSend = (r: SlotIndex) => {
  if (client.outcome !== "running") return;

  if (anyAwaiting()) return;

  if (slots[r].pc !== "empty") return;

  if (!client.probe && client.offset >= 3) return;

  const kind: Kind = client.probe
    ? "query"
    : client.offset === 0
      ? "c0"
      : client.offset === 1
        ? "c1"
        : "c2";

  slots[r] = {
    pc: "read",
    kind: kind,
    readParts: 0,
    readUploadId: false,
    awaiting: true,
    status: "none",
    next: 0,
  };
};

// edit-upload.ts L321-337: AbortSignal.timeout(120_000) abandons the response
// (fetch rejects with TimeoutError -> caught -> null), while the server request
// continues (assumption A1). failures++, then either error (>3) or probe=true.
// Guard: slot r is an active server request the client is still waiting on.
export const clientTimeout = (r: SlotIndex) => {
  if (slots[r].pc === "empty" || slots[r].pc === "done") return;

  if (!slots[r].awaiting) return;

  if (client.outcome !== "running") return;
  slots[r].awaiting = false;
  applyFailure();
};

// A Worker terminates or the request aborts while executing: any DB/R2 writes
// already done stay, the request stops without a response, and the slot is
// freed. If the client was waiting, fetch rejects with TypeError -> caught ->
// null -> L330-337 failure handling.
// Guard: slot r is executing on the server (not empty, response not yet sent).
export const crash = (r: SlotIndex) => {
  if (slots[r].pc === "empty" || slots[r].pc === "done") return;
  const wasAwaiting = slots[r].awaiting;
  slots[r] = emptySlot();

  if (wasAwaiting && client.outcome === "running") {
    applyFailure();
  }
};

// ---------------------------------------------------------------------------
// Worker PUT /api/library/upload/:id (web/worker/uploads.ts L161-252)
// ---------------------------------------------------------------------------

// uploads.ts L170-211: read row snapshot (WHERE deleting=0 AND expires>?),
// 404 if unavailable (L177), 200 {id} if upload_id is NULL (L182), query goes
// to head (L198), chunk validates Content-Range/content-length/type/encoding
// (L202-211) and returns 400 on mismatch.
// Guard: slot r is at the start of the PUT handler.
export const putRead = (r: SlotIndex) => {
  if (slots[r].pc !== "read") return;

  // L170-175: SELECT ... WHERE id=? AND deleting=0 AND (expires IS NULL OR expires>?)
  if (!row.exists || row.deleting || row.expired) {
    // L177: 404 Upload unavailable or expired.
    respond(r, "404", 0);

    return;
  }

  // Snapshot of upload_id at L170-175.
  if (!row.uploadIdSet) {
    // L182: if (!upload_id) return c.json({ id }) -> 200 receipt.
    respond(r, "200", 0);

    return;
  }

  if (slots[r].kind === "query") {
    // L180/L198: Content-Range bytes */size; bucket.head happens in putHead.
    slots[r] = {
      pc: "head",
      kind: "query",
      readParts: row.parts,
      readUploadId: true,
      awaiting: slots[r].awaiting,
      status: "none",
      next: 0,
    };

    return;
  }

  // L185-186: offset = parts.length*chunk, length = min(chunk, size-offset).
  // With N=3 equal chunks, offset = row.parts chunks and length = 1 chunk.
  // L202-211: client always sends content-type video/mp4, no content-encoding,
  // and content-length equal to the chunk length. The expected Content-Range
  // matches iff the request's chunk index k equals row.parts.
  const k = slots[r].kind === "c0" ? 0 : slots[r].kind === "c1" ? 1 : 2;

  if (k !== row.parts) {
    // L208-211: 400 Unexpected MP4 range. Resume this upload.
    respond(r, "400", 0);

    return;
  }

  slots[r] = {
    pc: "body",
    kind: slots[r].kind,
    readParts: row.parts,
    readUploadId: true,
    awaiting: slots[r].awaiting,
    status: "none",
    next: 0,
  };
};

// uploads.ts L198-199: for a query with upload_id set, head the object. If its
// size is not the clip size (object not complete), progress(offset) returns 308
// with Range bytes=0-(offset-1) (offset = readParts chunks). Otherwise fall
// through to the final DB update at L177.
// Guard: slot r is a query request that read an upload_id-set row.
export const putHead = (r: SlotIndex) => {
  if (slots[r].pc !== "head") return;

  if (r2.object !== "complete") {
    // L190-194/L198-199: progress(offset) -> 308, next = readParts chunks.
    respond(r, "308", slots[r].readParts);

    return;
  }

  slots[r] = {
    pc: "final",
    kind: "query",
    readParts: 0,
    readUploadId: false,
    awaiting: slots[r].awaiting,
    status: "none",
    next: 0,
  };
};

// uploads.ts L212-220: read body, validate length/ftyp (assumed valid client
// MP4), resumeMultipartUpload(key, upload_id) and uploadPart(parts.length+1).
// R2 rejects parts on a completed upload. Then L222 picks checkpoint (not last
// chunk) or L235 complete (last chunk).
// Guard: slot r passed header validation and has upload_id set.
export const putBody = (r: SlotIndex) => {
  if (slots[r].pc !== "body") return;

  if (r2.mpuCompleted) {
    // R2 rejects uploadPart on a completed multipart upload; handler throws 500.
    respond(r, "500", 0);

    return;
  }

  // L220: part number is parts.length+1 = readParts+1 (readParts is 0,1,2 here).
  const partNumber: 1 | 2 | 3 =
    slots[r].readParts === 0 ? 1 : slots[r].readParts === 1 ? 2 : 3;

  if (partNumber > r2.mpuParts) r2.mpuParts = partNumber;

  if (slots[r].readParts < 2) {
    // L222: offset + length < size -> checkpoint branch.
    slots[r] = {
      pc: "checkpoint",
      kind: slots[r].kind,
      readParts: slots[r].readParts,
      readUploadId: true,
      awaiting: slots[r].awaiting,
      status: "none",
      next: 0,
    };
  } else {
    // L222 false -> L235 complete branch.
    slots[r] = {
      pc: "complete",
      kind: slots[r].kind,
      readParts: slots[r].readParts,
      readUploadId: true,
      awaiting: slots[r].awaiting,
      status: "none",
      next: 0,
    };
  }
};

// uploads.ts L222-232: UPDATE clips SET parts=? WHERE id=? AND parts=?
// AND upload_id=? AND deleting=0. The CAS uses the snapshot from putRead.
// Success: progress(offset+length) 308 with next=readParts+1. Failure: 409.
// Guard: slot r uploaded a non-final chunk.
export const putCheckpoint = (r: SlotIndex) => {
  if (slots[r].pc !== "checkpoint") return;

  const cas =
    row.exists &&
    !row.deleting &&
    row.uploadIdSet &&
    slots[r].readUploadId &&
    row.parts === slots[r].readParts;

  if (!cas) {
    // L230-232: 409 Upload changed. Resume this upload.
    respond(r, "409", 0);

    return;
  }

  // L223-228: parts array gains the uploaded part (readParts+1 entries).
  if (slots[r].readParts === 0) row.parts = 1;
  else if (slots[r].readParts === 1) row.parts = 2;
  else row.parts = 3;
  // L231: progress(offset+length) -> 308 with next=readParts+1 chunks.
  respond(
    r,
    "308",
    slots[r].readParts === 0 ? 1 : slots[r].readParts === 1 ? 2 : 3
  );
};

// uploads.ts L235: await upload.complete(parts). parts is the snapshot parts
// array (1..readParts) plus the part just uploaded (readParts+1). With N=3 the
// last chunk has readParts=2, so the completed object is parts 1,2,3 in order.
// R2 rejects completing an already completed upload. Then fall through to L238.
// Guard: slot r uploaded the final chunk.
export const putComplete = (r: SlotIndex) => {
  if (slots[r].pc !== "complete") return;

  if (r2.mpuCompleted) {
    // Completing an already completed multipart upload fails -> handler 500.
    respond(r, "500", 0);

    return;
  }

  r2.mpuCompleted = true;
  r2.object = "complete";

  if (slots[r].readParts === 0) r2.objectParts = "p1";
  else if (slots[r].readParts === 1) r2.objectParts = "p12";
  else if (slots[r].readParts === 2) r2.objectParts = "p123";
  else r2.objectParts = "p1233";
  slots[r] = {
    pc: "final",
    kind: "query",
    readParts: 0,
    readUploadId: false,
    awaiting: slots[r].awaiting,
    status: "none",
    next: 0,
  };
};

// uploads.ts L238-243: UPDATE clips SET upload_id=NULL,expires=NULL,parts='[]'
// WHERE id=? AND deleting=0. If changes>0 return 200 {id} (L251); otherwise go
// to the orphan cleanup at L245. Note the UPDATE checks neither upload_id nor
// expires, only id and deleting=0.
// Guard: slot r reached the final DB update.
export const putFinal = (r: SlotIndex) => {
  if (slots[r].pc !== "final") return;

  if (!row.exists || row.deleting) {
    // L245: saved.meta.changes == 0 -> delete the object and return 410.
    slots[r] = {
      pc: "orphanDelete",
      kind: "query",
      readParts: 0,
      readUploadId: false,
      awaiting: slots[r].awaiting,
      status: "none",
      next: 0,
    };

    return;
  }

  row.uploadIdSet = false;
  row.expired = false;
  row.parts = 0;
  // L251: return c.json({ id }) -> 200 receipt.
  respond(r, "200", 0);
};

// uploads.ts L245-248: saved.meta.changes == 0 -> await bucket.delete(key),
// return 410 Upload expired. Deleting the key does not abort an in-progress
// multipart upload, so a later complete can recreate the object.
// Guard: slot r's final DB update changed no row.
export const putOrphanDelete = (r: SlotIndex) => {
  if (slots[r].pc !== "orphanDelete") return;
  // L246: await bucket.delete(key)
  r2.object = "none";
  r2.objectParts = "none";
  // L248: 410 Upload expired.
  respond(r, "410", 0);
};

// ---------------------------------------------------------------------------
// Client response handling (web/src/lib/edit-upload.ts L328-362,
// web/src/lib/api.ts L140-170)
// ---------------------------------------------------------------------------

// Guard: slot r has a response ready and the client is waiting for it.
export const clientReceive = (r: SlotIndex) => {
  if (slots[r].pc !== "done") return;

  if (!slots[r].awaiting) return;

  if (client.outcome !== "running") return;
  const status = slots[r].status;
  const next = slots[r].next;

  if (status === "200") {
    // L356-362: receipt.id === clipId -> progress(100), return -> done.
    client.outcome = "done";
    slots[r] = emptySlot();

    return;
  }

  if (status === "308") {
    // L340-354: parse Range bytes=0-(n); next = n+1 (chunk units).
    // Throw if (!probe && next <= offset) || next >= file.size (3 chunks).
    if ((!client.probe && next <= client.offset) || next >= 3) {
      client.outcome = "error";
      slots[r] = emptySlot();

      return;
    }

    // L349-351: if (next > offset) failures=0; offset=next; probe=false.
    if (next > client.offset) client.failures = 0;
    client.offset = next;
    client.probe = false;
    slots[r] = emptySlot();

    return;
  }

  if (
    status === "400" ||
    status === "404" ||
    status === "409" ||
    status === "410"
  ) {
    // api.ts L149-167: for PUT only 308/429/5xx pass through; other non-ok
    // responses make checkedFetch throw -> sendExport rejects -> error.
    client.outcome = "error";
    slots[r] = emptySlot();

    return;
  }

  // status 429 or 500: api.ts L149-153 returns the response; edit-upload.ts
  // L330-337 counts a failure, then error if failures > 3 else probe=true.
  slots[r] = emptySlot();
  applyFailure();
};

// ---------------------------------------------------------------------------
// Expiry and cleanup (web/worker/uploads.ts L300-334)
// ---------------------------------------------------------------------------

// Time advances until clips.expires <= now. Finalized rows have expires=NULL
// (L240) and cannot expire.
export const expire = () => {
  if (!row.exists) return;

  if (!row.uploadIdSet) return;

  if (row.expired) return;
  row.expired = true;
};

// uploads.ts L327-333: cleanup() phase 2:
// UPDATE clips SET deleting=1 WHERE id IN (SELECT id FROM clips WHERE
// expires<=? AND deleting=0 LIMIT 20). Marks newly expired rows for the next
// run's phase 1. Guard: cleanup is idle and the row is expired, present and
// not already marked.
export const cleanupMark = () => {
  if (cleanupPhase !== "idle") return;

  if (!row.exists || !row.expired || row.deleting) return;
  row.deleting = true;
};

// uploads.ts L314-325: cleanup() phase 1:
// SELECT id FROM clips WHERE deleting=1 LIMIT 20 (L314-316), then
// env.EDITS.delete(edits/<id>) (L319) for rows marked deleting=1 by an earlier
// run or a user delete. A3: the next run happens after any PUT that started
// before the mark has finished or crashed, so no request slot is active.
// Deleting the object does not abort the multipart upload (the bucket's
// abort-incomplete lifecycle rule handles unfinished parts separately).
export const cleanupR2 = () => {
  if (cleanupPhase !== "idle") return;

  if (!row.exists || !row.deleting || !noRequests()) return;
  r2.object = "none";
  r2.objectParts = "none";
  cleanupPhase = "rows";
};

// uploads.ts L320-324: DELETE FROM clips WHERE id=? AND deleting=1 batch.
// Guard: cleanup phase 1 deleted the R2 key for the marked row.
export const cleanupRows = () => {
  if (cleanupPhase !== "rows") return;
  row = {
    exists: false,
    parts: 0,
    uploadIdSet: false,
    deleting: false,
    expired: false,
  };
  cleanupPhase = "idle";
};

// ---------------------------------------------------------------------------
// State-space reduction
// ---------------------------------------------------------------------------

// The three request slots are interchangeable: every action selects a slot by
// the r parameter (r ranges over all three) and no action or invariant reads a
// slot's index except to pick that slot. Sorting the three slot encodings in
// the view quotients only by slot permutations and loses no behavior.
//
// Once the client outcome is done or error, no action reads offset, probe, or
// failures (clientSend/clientTimeout/clientReceive require outcome running and
// crash only calls applyFailure while running), and P2/P5 read only outcome, so
// the view collapses those terminal fields to the outcome alone.
//
// The view is kept compact on purpose: tla 0.0.24 picks multiple workers when
// ProgramCode has >= 1000 definitions, and its multi-worker heap-state encoder
// fails on this model. Staying under 1000 definitions keeps the default run on
// one worker.
function slotStr(s: Slot): string {
  return `${s.pc}|${s.kind}|${s.readParts}|${s.readUploadId}|${s.awaiting}|${s.status}|${s.next}`;
}

function clientStr(): string {
  if (client.outcome === "running") {
    return `${client.offset}|${client.probe}|${client.failures}`;
  }

  return client.outcome;
}

/** @view */
export const view = () => {
  let a = slotStr(slots[0]);
  let b = slotStr(slots[1]);
  let c = slotStr(slots[2]);

  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }

  if (b > c) {
    const t = b;
    b = c;
    c = t;
  }

  if (a > b) {
    const t = a;
    a = b;
    b = t;
  }

  return {
    row: row,
    r2: r2,
    cleanupPhase: cleanupPhase,
    client: clientStr(),
    slots: a + "|" + b + "|" + c,
  };
};

// ---------------------------------------------------------------------------
// Invariants
// ---------------------------------------------------------------------------

// P1: a visible row (!uploadIdSet && !deleting && exists) implies the R2 object
// is complete. (uploads.ts L182, L238-251.)
export const P1_visibleImpliesObjectComplete = () => {
  if (row.exists && !row.uploadIdSet && !row.deleting) {
    return r2.object === "complete";
  }

  return true;
};

// P2: client outcome done implies the row is complete (upload_id NULL, not
// deleting, exists, not expired). (uploads.ts L182, L238-251; edit-upload.ts L356-362.)
export const P2_doneImpliesRowComplete = () => {
  if (client.outcome !== "done") return true;

  return row.exists && !row.uploadIdSet && !row.deleting && !row.expired;
};

// P3: a completed object holds parts 1..N in order (p123), and nothing was
// appended after completion. (uploads.ts L219-235.)
export const P3_completedObjectPartsInOrder = () => {
  if (r2.object !== "complete") return true;

  return r2.objectParts === "p123";
};

// P4: noOrphan: with no request in flight and cleanup idle, an object exists
// only if the row exists. (uploads.ts L245-248, L310-325.)
export const P4_noOrphan = () => {
  if (noRequests() && cleanupPhase === "idle" && r2.object === "complete") {
    return row.exists;
  }

  return true;
};

// P5: a client error implies the server would really reject the next correct
// request (safety form). The next correct request after an error is a probe
// (resume: edit-upload.ts L301, L315-316, L284-291). A probe is rejected iff
// the row is not visible: missing, deleting, or expired (uploads.ts L170-177).
export const P5_errorImpliesServerRejects = () => {
  if (client.outcome !== "error") return true;
  const probeAccepted = row.exists && !row.deleting && !row.expired;

  return !probeAccepted;
};
