// TLA-ts model of the private-library edit-upload reservation lifecycle.
//
// Sources (paths relative to the repo root):
//   web/worker/uploads.ts            /api/library/upload/start (L12-98), PUT (L100-191),
//                                    /complete (L193-211), removeFile (L214-219), cleanup (L221-246)
//   web/worker/index.ts              visible predicate (L103), DELETE /api/clips/:id (L200-223),
//                                    scheduled cleanup (L278)
//   web/src/lib/edit-upload.ts       runJob (L87-166), useUploads pause/resume/enqueue/remove (L217-269),
//                                    sendExport progress/receipt (L284-363)
//   web/migrations/0017_private_library.sql  clips columns and UNIQUE(user_id,job) (L37-48)
//   web/wrangler.app.jsonc           cron */15 (L25)
//
// Scaling / bounds (documented in the final report too):
//   2 tabs (0, 1); 3 jobs (0, 1, 2), each enqueued at most once, with fixed
//   sizes job 0 = 1, job 1 = 2, job 2 = 1 (covering both 1 and 2).
//   PENDING_MAX = 2 (scaled down from 32); LIMIT = 3 (scaled down from 5 GiB = 5368709120).
//   The SQL total<5000 clause is omitted from the predicate because with at most 3 jobs
//   total<=3<5000 always holds.
//   Row ids come from a counter capped at 2 successful inserts so the state space stays finite
//   (enough for two pending reservations, a conflicting start, and one retry after cleanup).
//   Each tab has at most one start request slot (one in-flight /start per tab) and holds at
//   most one job lock at a time.
//
// Row model: a row exists at most once per job because of UNIQUE(user_id,job)
// (0017_private_library.sql L44). `pending` means upload_id IS NOT NULL, `deleting` means
// deleting=1, `expired` means the row's expires timestamp has passed (expires <= now).
// A completed row has pending=false and expired=false (upload_id=NULL, expires=NULL, uploads L179).
// Client job.error is not tracked because no modeled guard or invariant reads it.

type Tab = 0 | 1;
type Job = 0 | 1 | 2;
type Size = 1 | 2;
type JobState = {
  status: 0 | 1 | 2; // 0 never enqueued, 1 exists in IDB queue, 2 removed
  clipId: number; // 0 = none, otherwise row id returned by /start
  percent: 0 | 100;
  done: boolean; // job.url set after /complete confirmation
};

type Row = {
  present: boolean;
  id: number; // 0 when absent
  size: Size;
  pending: boolean; // upload_id != NULL
  deleting: boolean; // deleting = 1
  expired: boolean; // expires <= now
};

type Slot = {
  // 0 idle
  // 1 request sent, awaiting startRead (uploads.ts L49-57)
  // 2 awaiting EDITS.createMultipartUpload (uploads.ts L58-59)
  // 3 awaiting INSERT OR IGNORE (uploads.ts L62-95)
  // 4 reply success with new id (uploads.ts L97)
  // 5 reply reuse previous id (uploads.ts L54-56)
  // 6 reply 409 "This upload has changed." (uploads.ts L57)
  // 7 reply 409 "Library full..." (uploads.ts L88-94)
  pc: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  job: Job;
  sawPrevious: boolean;
  id: number; // id read by startRead (reuse) or inserted by startInsert (success)
  orphaned: boolean; // sending tab crashed/removed while the server request was in flight
};

const jobSize = (job: Job): Size => (job === 1 ? 2 : 1);

const emptyRow = (): Row => ({
  present: false,
  id: 0,
  size: 1,
  pending: false,
  deleting: false,
  expired: false,
});

const emptySlot = (): Slot => ({
  pc: 0,
  job: 0,
  sawPrevious: false,
  id: 0,
  orphaned: false,
});

// Shared client queue (IndexedDB jobs store is per account, shared by both tabs).
let jobs: JobState[] = [
  { status: 0, clipId: 0, percent: 0, done: false },
  { status: 0, clipId: 0, percent: 0, done: false },
  { status: 0, clipId: 0, percent: 0, done: false },
];

// Server clips rows, indexed by the job that owns them (UNIQUE(user_id,job)).
let rows: Row[] = [emptyRow(), emptyRow(), emptyRow()];

// Web Lock per job: -1 none, 0 tab A, 1 tab B (edit-upload.ts L75, L88-92).
let locks: number[] = [-1, -1, -1];

// Per-tab in-flight /start request slot (what that request read/captured).
let slots: Slot[] = [emptySlot(), emptySlot()];

// Fresh row id counter. Capped by the guard in startInsert at 2 inserts.
let nextId: number = 1;

// Historical check flags for I2 and I4 (monotone: once a bad reply happened, it stays true).
let falseFull: boolean = false;
let badStartId: boolean = false;

// ---- read-only helpers -----------------------------------------------------

const pendingRows = () => {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    if (rows[i].present && rows[i].pending) n = n + 1;
  }
  return n;
};

const usedSize = () => {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    if (rows[i].present) n = n + rows[i].size;
  }
  return n;
};

// ---- actions ---------------------------------------------------------------

// enqueue(details, file): edit-upload.ts L232-256. Creates the IDB job with
// percent 0 (L240-247) and calls resume(id) (L253). Validation (L235-239) is
// assumed to have accepted the job's fixed size; each job id is enqueued once.
export const enqueue = (job: Job) => {
  // Guard: L240 creates a fresh UUID per enqueue; model each job slot once.
  if (jobs[job].status !== 0) return;
  jobs[job] = {
    status: 1,
    clipId: 0,
    percent: 0,
    done: false,
  };
};

// runJob(account, id, refresh): edit-upload.ts L87-166.
// navigator.locks.request(lock(id), { ifAvailable: true }, ...) (L88-92): if the
// lock is not available the callback returns without running (L91-92). It reads
// the job (L96-100), sets a fresh AbortController/transfers entry (L101-103),
// clears job.error and checkpoints (L117-118), and, when !clipId || percent<100
// (L120), reads the file and sends /start (L121-132). If clipId is set and
// percent===100 it skips the start and goes straight to the complete step (L150-156).
export const runJob = (tab: Tab, job: Job) => {
  // Guard L96-100: no job in IDB or job.url already set -> returns.
  if (jobs[job].status !== 1 || jobs[job].done) return;
  // Guard L88-92: ifAvailable lock; a held lock makes the callback return.
  if (locks[job] !== -1) return;
  // Bound: each tab runs at most one job at a time in this model.
  for (let j = 0; j < 3; j++) {
    if (locks[j] === tab) return;
  }
  const needsStart = jobs[job].clipId === 0 || jobs[job].percent < 100;
  // Bound: one in-flight /start slot per tab.
  if (needsStart && slots[tab].pc !== 0) return;

  locks[job] = tab;
  // L117-118: job.error = undefined; checkpoint (error text is not modelled).
  if (needsStart) {
    // The old clipId is not read while percent<100: /start overwrites it at
    // L134-136 (the resume flag only chooses probe vs chunk in sendExport, which
    // reaches the same PUT outcome). Canonicalizing it to 0 keeps states finite.
    jobs[job].clipId = 0;
    // L128-132: send POST /api/library/upload/start with kind edit, jobId=id,
    // and the job details (fixed job size). The request is now in flight.
    slots[tab] = {
      pc: 1,
      job,
      sawPrevious: false,
      id: 0,
      orphaned: false,
    };
  }
};

// startRead(r): uploads.ts L49-57.
// SELECT id,size,deleting FROM clips WHERE user_id=? AND job=? (L49-52).
// If a previous row exists and size matches and deleting=0, reuse previous.id
// (L54-56) without checking expires; otherwise if a previous row exists reply
// 409 "This upload has changed." (L57); if none, continue to create the MPU.
export const startRead = (tab: Tab) => {
  // Guard: request reached the handler after /start was sent.
  if (slots[tab].pc !== 1) return;
  const job = slots[tab].job;
  if (rows[job].present) {
    slots[tab].sawPrevious = true;
    if (rows[job].size === jobSize(job) && !rows[job].deleting) {
      slots[tab].id = rows[job].id;
      slots[tab].pc = 5;
    } else {
      slots[tab].id = 0;
      slots[tab].pc = 6;
    }
    // An orphaned request has no client to receive this reply; the server side
    // is done, so free its slot immediately (same result as startReply's orphan branch).
    if (slots[tab].orphaned) slots[tab] = emptySlot();
  } else {
    slots[tab].sawPrevious = false;
    slots[tab].id = 0;
    slots[tab].pc = 2;
  }
};

// startCreateMpu(r): uploads.ts L58-59.
// const id = crypto.randomUUID(); await EDITS.createMultipartUpload(...).
// This await is an interleaving boundary: another tab can insert for the same job
// before this request reaches startInsert.
export const startCreateMpu = (tab: Tab) => {
  // Guard: startRead found no previous row.
  if (slots[tab].pc !== 2) return;
  slots[tab].pc = 3;
};

// startInsert(r): uploads.ts L62-95.
// INSERT OR IGNORE INTO clips(...) SELECT ... WHERE used+size<=LIMIT AND
// total<5000 AND pending<32 (L62-83). OR IGNORE swallows both the quota filter
// (no row selected) and UNIQUE(user_id,job) conflicts (0017 L44).
// changes==0 -> abort MPU and reply 409 "Library full or too many pending saves"
// (L85-95); otherwise reply with destination(id) (L97).
export const startInsert = (tab: Tab) => {
  // Guard: request passed the createMultipartUpload await.
  if (slots[tab].pc !== 3) return;
  const job = slots[tab].job;
  const size = jobSize(job);
  // L65-66: used=sum(size), total=count(*), pending=count(upload_id) over all
  // user rows with videoId IS NULL (no deleting/expires filter). total<5000 is
  // always true with at most 3 jobs, so it is omitted here.
  const quotaOk = usedSize() + size <= 3 && pendingRows() < 2;
  const uniqueConflict = rows[job].present;
  if (quotaOk && !uniqueConflict) {
    // Bound: at most 2 successful inserts in one run.
    if (nextId > 2) return;
    rows[job] = {
      present: true,
      id: nextId,
      size,
      pending: true,
      deleting: false,
      expired: false,
    };
    slots[tab].id = nextId;
    slots[tab].pc = 4;
    nextId = nextId + 1;
  } else {
    // L85-95: changes==0 -> abort + 409 "Library full or too many pending saves".
    slots[tab].pc = 7;
    // I2: the reply claims the quota predicate was false; if it was true, the
    // failure was a swallowed UNIQUE(user_id,job) conflict (or CHECK, not modelled).
    if (quotaOk) falseFull = true;
  }
  // Orphaned request: server side is done and no client will handle the reply.
  if (slots[tab].orphaned) slots[tab] = emptySlot();
};

// startReply(tab): client handles the /start response, edit-upload.ts L128-136,
// L157-160, L161-165. Success sets job.clipId = target.clipId and checkpoints
// (L134-136); 409 throws in checkedFetch (api.ts L155-166), catch sets job.error
// (L157-160) and finally releases the lock (L161-165). If the tab crashed/removed
// while the request was in flight (orphaned), the server side effects stay but the
// reply is not applied to the job.
export const startReply = (tab: Tab) => {
  // Guard: server produced a reply for this slot.
  if (slots[tab].pc < 4 || slots[tab].pc > 7) return;
  const job = slots[tab].job;
  const pc = slots[tab].pc;
  if (slots[tab].orphaned || jobs[job].status !== 1) {
    slots[tab] = emptySlot();
    return;
  }
  if (pc === 4 || pc === 5) {
    const id = slots[tab].id;
    // I4: a clipId returned by /start must pass the PUT row check (uploads.ts L111):
    // the job's row exists with that id, deleting=0, and not expired.
    if (
      !rows[job].present ||
      rows[job].id !== id ||
      rows[job].deleting ||
      rows[job].expired
    )
      badStartId = true;
    // L134-136: job.clipId = target.clipId; checkpoint. resume flag only affects
    // the probe in sendExport; the lock stays held for the upload step.
    jobs[job].clipId = id;
    slots[tab] = emptySlot();
  } else {
    // L57 or L88-94 + L157-160: 409 "This upload has changed." or
    // "Library full or too many pending saves." -> catch, lock released.
    jobs[job].clipId = 0;
    locks[job] = -1;
    slots[tab] = emptySlot();
  }
};

// uploadAll(job): sendExport chunk protocol (edit-upload.ts L284-363) and
// PUT /:id (uploads.ts L100-191) as one atomic step.
// The PUT first reads the row with deleting=0 AND (expires IS NULL OR expires>?)
// (uploads.ts L109-116; 404 if absent). If upload_id is already NULL it returns
// {id} immediately (L121); otherwise after the final chunk it runs
// UPDATE clips SET upload_id=NULL,expires=NULL,parts='[]' WHERE id=? AND deleting=0
// (L177-182; 410 if changes==0, L184-188) and returns {id} (L190).
// The client checks receipt.id === clipId and calls progress(100) (edit-upload L356-360).
export const uploadAll = (job: Job) => {
  // Guard: job is being run (lock held by a tab), has a clipId, has not reached 100%.
  if (jobs[job].status !== 1 || jobs[job].done) return;
  if (jobs[job].clipId === 0 || jobs[job].percent !== 0) return;
  const tab = locks[job];
  if (tab === -1) return;
  // Guard: the start reply has been applied and the slot is idle.
  if (slots[tab].pc !== 0) return;

  const usable =
    rows[job].present &&
    rows[job].id === jobs[job].clipId &&
    !rows[job].deleting &&
    !rows[job].expired;
  if (!usable) {
    // uploads.ts L116: 404 "Upload unavailable or expired." -> catch L157-160
    // records an error, finally L161-165 releases the lock.
    jobs[job].clipId = 0;
    locks[job] = -1;
    return;
  }
  // L177-182 final UPDATE: upload_id=NULL, expires=NULL. L121: an already
  // complete row returns {id} without changing the row.
  if (rows[job].pending) {
    rows[job].pending = false;
    rows[job].expired = false;
  }
  // edit-upload.ts L356-360: matching receipt -> progress(100).
  jobs[job].percent = 100;
};

// finish(tab): edit-upload.ts L152-156 -> POST /api/library/upload/complete
// (uploads.ts L193-211). The server checks user_id, id, videoId IS NULL,
// upload_id IS NULL, deleting=0 (L199-205; 404 otherwise) and returns the url
// (L207-210). The client sets job.url and checkpoints (L155-156); on failure
// catch sets job.error (L157-160); finally releases the lock (L161-165).
export const finish = (tab: Tab) => {
  // Guard: find the job this tab holds the lock for.
  let job = -1;
  for (let j = 0; j < 3; j++) {
    if (locks[j] === tab) job = j;
  }
  if (job === -1) return;
  if (
    jobs[job].status !== 1 ||
    jobs[job].done ||
    jobs[job].percent !== 100 ||
    jobs[job].clipId === 0
  )
    return;

  // uploads.ts L199-205: ready iff upload_id IS NULL and deleting=0 for this id.
  const ready =
    rows[job].present &&
    rows[job].id === jobs[job].clipId &&
    !rows[job].pending &&
    !rows[job].deleting;
  if (ready) {
    jobs[job].done = true;
    // Once done, runJob returns early (L100) and no action reads clipId.
    jobs[job].clipId = 0;
  }
  // L161-165: lock callback finishes and the Web Lock is released.
  locks[job] = -1;
};

// remove(tab, id): edit-upload.ts L258-269. checkAccount (L259), pause(id)
// (L260 -> L217-221: abort local transfer and broadcast stop to other tabs,
// received at L82-85), then await navigator.locks.request(lock(id), ...) which
// waits until the lock is free (L261-267), deletes the local job and file
// (L262-266), and refreshes (L268). No server call is made.
export const remove = (tab: Tab, job: Job) => {
  // Guard: nothing to remove if the job is not in the queue.
  if (jobs[job].status !== 1) return;
  const holder = locks[job];
  // While a /start request is between read and insert the holder is awaiting
  // the response and still holds the lock (edit-upload L128-136); pause does not
  // pass the AbortSignal to startEditUpload (api.ts L219-231), so remove waits.
  if (
    holder !== -1 &&
    slots[holder].job === job &&
    slots[holder].pc >= 1 &&
    slots[holder].pc <= 3
  )
    return;
  if (holder !== -1) {
    // pause aborts the runJob after the in-flight response is processed; a reply
    // already ready is discarded, so its slot is freed immediately.
    locks[job] = -1;
    if (slots[holder].pc !== 0 && slots[holder].job === job) {
      slots[holder] = emptySlot();
    }
  }
  // L262-266: delete the local job/file. Server row (and any in-flight server
  // request for this job) is untouched.
  jobs[job] = {
    status: 2,
    clipId: 0,
    percent: 0,
    done: false,
  };
};

// tabCrash(tab): a crashed/reloaded tab releases its Web Lock without sending
// an event (edit-upload.ts L190-192; Web Locks are released by the browser).
// Any /start request already sent by the tab keeps running server-side, but its
// reply can no longer be applied to the client job.
export const tabCrash = (tab: Tab) => {
  // No-op when the tab holds no lock and its slot is idle/already orphaned.
  for (let j = 0; j < 3; j++) {
    if (locks[j] === tab) {
      locks[j] = -1;
      // A percent<100 job will send /start again on the next runJob and get a
      // fresh clipId; its old clipId is not read (see runJob).
      if (jobs[j].percent < 100) jobs[j].clipId = 0;
    }
  }
  // If the server reply is already ready (pc 4-7) it is simply lost; only a
  // request still in the server stages (pc 1-3) stays orphaned until it replies.
  if (slots[tab].pc >= 1 && slots[tab].pc <= 3) {
    slots[tab].orphaned = true;
  } else if (slots[tab].pc >= 4) {
    slots[tab] = emptySlot();
  }
};

// expire(job): the row's expires timestamp passes. Rows are inserted with
// expires = Date.now() + day (uploads.ts L6, L79) and cleanup selects
// expires<=now (uploads.ts L234). Only pending rows have a non-NULL expires;
// the final UPDATE clears expires (L179). Time passing is an environment action.
export const expire = (job: Job) => {
  // Guard: only a live pending row can expire.
  if (
    !rows[job].present ||
    !rows[job].pending ||
    rows[job].expired ||
    rows[job].deleting
  )
    return;
  rows[job].expired = true;
};

// cleanupMark: uploads.ts L232-237, run by the */15 cron (wrangler.app.jsonc L25,
// index.ts L278). UPDATE clips SET deleting=1 WHERE id IN
// (SELECT id FROM clips WHERE expires<=? LIMIT 20) RETURNING id. With 3 jobs the
// LIMIT 20 is never binding. Marks every expired row deleting=1.
export const cleanupMark = () => {
  // Setting deleting=true on an already-deleting row is no change, so the action
  // is a no-op (not a step) when no expired row exists.
  for (let j = 0; j < 3; j++) {
    if (rows[j].present && rows[j].expired) rows[j].deleting = true;
  }
};

// cleanupDelete: uploads.ts L240-245. Deletes the R2 object (L240) and runs
// DELETE FROM clips WHERE id=? AND deleting=1 (L241-245) for the expired rows
// returned by cleanupMark. Modelled as removing every deleting row; user-deleted
// rows also reach this state (DELETE handler, index.ts L213-220).
export const cleanupDelete = () => {
  // Resetting a row that is not deleting would change state, so the body only
  // touches present&&deleting rows; when none exist the action is a no-op.
  for (let j = 0; j < 3; j++) {
    if (rows[j].present && rows[j].deleting) rows[j] = emptyRow();
  }
};

// userDelete(job): DELETE /api/clips/:id, web/worker/index.ts L200-223.
// visible = user_id=? AND upload_id IS NULL AND deleting=0 (L103). The first
// DELETE only removes videoId IS NOT NULL rows (L204-210), so an edit row goes
// through UPDATE clips SET deleting=1,expires=0 WHERE visible AND videoId IS NULL
// (L213-217), then removeFile deletes the bucket object and runs
// DELETE FROM clips WHERE id=? AND deleting=1 (uploads.ts L214-219).
// Modelled as the hidden/deleting state; cleanupDelete removes the row. This
// over-approximates the success path where removeFile deletes the row immediately
// and includes the storage-failure path the comment at index.ts L212 describes.
export const userDelete = (job: Job) => {
  // Guard: row is visible (upload_id IS NULL => !pending, deleting=0).
  if (!rows[job].present || rows[job].pending || rows[job].deleting) return;
  rows[job].deleting = true;
  rows[job].expired = true;
};

// Tabs 0 and 1 are interchangeable: every action and invariant treats them
// symmetrically. tabCode orders the two tabs by their slot record and the set
// of jobs they lock; when both codes are equal, slots and lock masks are equal,
// so swapping tabs leaves the state unchanged. The view picks the canonical
// orientation so TLC explores one representative per tab-swap orbit.
const flipLock = (v: number) => (v === -1 ? -1 : 1 - v);

const tabCode = (t: number) =>
  (slots[t].pc * 1000 + slots[t].job * 100 + slots[t].id * 10 +
    (slots[t].orphaned ? 2 : 0)) * 8 +
  (locks[0] === t ? 1 : 0) + (locks[1] === t ? 2 : 0) + (locks[2] === t ? 4 : 0);

/** @view */
export const view = () => {
  if (tabCode(0) <= tabCode(1)) {
    return [jobs, rows, locks, slots, nextId, falseFull, badStartId];
  }
  return [
    jobs,
    rows,
    [flipLock(locks[0]), flipLock(locks[1]), flipLock(locks[2])],
    [slots[1], slots[0]],
    nextId,
    falseFull,
    badStartId,
  ];
};

// ---- invariants ------------------------------------------------------------

// I1 quota: pending rows <= PENDING_MAX and sum of row sizes <= LIMIT.
// Matches the INSERT predicate in uploads.ts L65-66 with scaled constants.
export const quota = () => pendingRows() <= 2 && usedSize() <= 3;

// I2 noFalseFull: a "Library full or too many pending saves" reply implies the
// quota predicate (uploads.ts L66) really was false when INSERT OR IGNORE ran.
export const noFalseFull = () => !falseFull;

// I3 freeSlotsReachable: when no unfinished save remains in any client queue,
// a new start cannot fail on the pending limit: pending rows must be < PENDING_MAX.
export const freeSlotsReachable = () => {
  for (let j = 0; j < 3; j++) {
    if (jobs[j].status === 1 && !jobs[j].done) return true;
  }
  return pendingRows() < 2;
};

// I4 startIdUsable: every clipId returned by /start passes the PUT row check
// expires>now at uploads.ts L111 (deleting=0 and not expired).
export const startIdUsable = () => !badStartId;

// I5 percent===100 implies the server row is complete (upload_id NULL, not
// deleting, not expired) or user-deleted (deleting=1 or row gone).
export const percentCompleteOrDeleted = () => {
  for (let j = 0; j < 3; j++) {
    if (jobs[j].status === 1 && jobs[j].percent === 100) {
      if (!rows[j].present) continue;
      if (!rows[j].deleting && (rows[j].pending || rows[j].expired))
        return false;
    }
  }
  return true;
};

// I6 atMostOneRunner: locks[job] is single-valued, so at most one tab can hold
// a job's Web Lock. A live (non-orphaned) in-flight start request is a runner
// for its job, so it must belong to the tab that holds that job's lock. (A
// crashed tab's orphaned request is no longer a runner.)
export const atMostOneRunner = () => {
  for (let t = 0; t < 2; t++) {
    if (
      slots[t].pc !== 0 &&
      !slots[t].orphaned &&
      locks[slots[t].job] !== t
    )
      return false;
  }
  return true;
};
