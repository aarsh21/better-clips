// TLA-ts model of the private-library edit-upload reservation lifecycle.
//
// Sources (paths relative to the repo root):
//   web/worker/uploads.ts            /api/library/upload/start (L12-159), PUT (L161-252),
//                                    /complete (L254-272), /cancel (L274-290), removeFile (L293-298),
//                                    cleanup (L300-334)
//   web/worker/index.ts              visible predicate (L103), DELETE /api/clips/:id (L200-224),
//                                    scheduled cleanup (L279)
//   web/src/lib/edit-upload.ts       runJob (L87-166), useUploads pause/resume/enqueue/remove (L217-270),
//                                    sendExport progress/receipt (L285-364)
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
// A completed row has pending=false and expired=false (upload_id=NULL, expires=NULL, uploads L232).
// The /start quota aggregate filters deleting=0 (uploads L121), so a row marked deleting=1
// by cancel, user delete or cleanupMark no longer counts as pending or used.
// Client job.error is not tracked because no modeled guard or invariant reads it.
//
// Time assumption (A2): a /start request or its ready reply for a job is delivered and handled
// within 24 hours, so expire() does not fire while any slot is active for that job. A crashed
// tab's request is still active server-side until it replies.
//
// ProgramCode size is kept under 1000 definitions so tla 0.0.24 stays on one worker.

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
  pending: boolean; // upload_id != NULL
  deleting: boolean; // deleting = 1
  expired: boolean; // expires <= now
};

type Slot = {
  // 0 idle
  // 1 request sent, awaiting findPrevious (uploads.ts L49-61, L110-112)
  // 2 awaiting EDITS.createMultipartUpload for a fresh row (uploads.ts L114-115)
  // 3 awaiting INSERT OR IGNORE (uploads.ts L118-139)
  // 4 awaiting abort + re-read after insert changes==0, insert-time quota false (L141-147)
  // 5 awaiting abort + re-read after insert changes==0, insert-time quota true (L141-147)
  // 6 awaiting EDITS.createMultipartUpload to renew an expired pending row (L83-85)
  // 7 awaiting renewal UPDATE ... WHERE id=? AND deleting=0 AND upload_id IS NOT NULL
  //   AND expires<=? (uploads.ts L86-93)
  // 8 reply success with new id (uploads.ts L158)
  // 9 reply reuse previous id (uploads.ts L79-81, L76-77, L105)
  // 10 reply 409 "This upload has changed." (uploads.ts L73-74, L95-97)
  // 11 reply 409 "Library full..." after re-read found no row (uploads.ts L149-155)
  pc: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  job: Job;
  id: number; // id read by startRead (reuse) or inserted by startInsert (success)
  orphaned: boolean; // sending tab crashed/removed while the server request was in flight
};

const emptyRow = (): Row => ({
  present: false,
  id: 0,
  pending: false,
  deleting: false,
  expired: false,
});

const emptySlot = (): Slot => ({
  pc: 0,
  job: 0,
  id: 0,
  orphaned: false,
});

// Shared client queue (IndexedDB jobs store is per account, shared by both tabs).
const jobs: JobState[] = [
  { status: 0, clipId: 0, percent: 0, done: false },
  { status: 0, clipId: 0, percent: 0, done: false },
  { status: 0, clipId: 0, percent: 0, done: false },
];

// Server clips rows, indexed by the job that owns them (UNIQUE(user_id,job)).
const rows: Row[] = [emptyRow(), emptyRow(), emptyRow()];

// Web Lock per job: -1 none, 0 tab A, 1 tab B (edit-upload.ts L75, L88-92).
const locks: number[] = [-1, -1, -1];

// Per-tab in-flight /start request slot (what that request read/captured).
const slots: Slot[] = [emptySlot(), emptySlot()];

// Fresh row id counter. Capped by the guard in startInsert at 2 inserts.
let nextId: number = 1;

// Historical check flags for I2 and I4 (monotone: once a bad reply happened, it stays true).
let falseFull: boolean = false;
let badStartId: boolean = false;

// ---- read-only helpers -----------------------------------------------------

const pendingRows = () => {
  let n = 0;

  for (let i = 0; i < 3; i++)
    if (rows[i].present && rows[i].pending && !rows[i].deleting) n++;

  return n;
};

const usedSize = () => {
  let n = 0;

  for (let i = 0; i < 3; i++)
    if (rows[i].present && !rows[i].deleting) n += i === 1 ? 2 : 1;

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
  for (let j = 0; j < 3; j++) if (locks[j] === tab) return;
  // percent===100 with status 1 and !done implies clipId!==0 (only uploadAll sets
  // 100, and finish sets done when it clears clipId), so this equals L120's test.
  const needsStart = jobs[job].percent < 100;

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
      id: 0,
      orphaned: false,
    };
  }
};

// answer(tab, job): uploads.ts L66-108, shared by the initial previous-row
// branch (L110-112) and the re-read after an insert conflict (L145-147).
// - wrong size or deleting=1 -> 409 "This upload has changed." (pc 10)
// - completed row (upload_id NULL) or unexpired pending row -> reuse id (pc 9)
// - expired pending row (upload_id NOT NULL, expires<=now) -> renew in place:
//   await createMultipartUpload (pc 6), then the CAS UPDATE (pc 7).
const answer = (tab: Tab, job: Job) => {
  if (!rows[job].deleting) {
    slots[tab].id = rows[job].id;

    if (!rows[job].pending || !rows[job].expired) slots[tab].pc = 9;
    else slots[tab].pc = 6;
  } else {
    slots[tab].id = 0;
    slots[tab].pc = 10;
  }
};

// startRead(r): uploads.ts findPrevious SELECT (L49-61) then answer (L66-108).
// If a row exists, answer may reply directly (pc 9/10) or start renewing an
// expired pending row (pc 6); if none, continue to create the fresh MPU.
export const startRead = (tab: Tab) => {
  // Guard: request reached the handler after /start was sent.
  if (slots[tab].pc !== 1) return;
  const job = slots[tab].job;

  if (rows[job].present) answer(tab, job);
  else {
    slots[tab].id = 0;
    slots[tab].pc = 2;
  }

  // An orphaned request has no client to receive a ready reply (pc 8-10), so
  // free its slot; a renewal (pc 6) or fresh create (pc 2) still runs server-side.
  if (slots[tab].orphaned && slots[tab].pc >= 8) slots[tab] = emptySlot();
};

// startCreateMpu(r): uploads.ts L114-115.
// const id = crypto.randomUUID(); await EDITS.createMultipartUpload(...).
// This await is an interleaving boundary: another tab can insert for the same job
// before this request reaches startInsert.
export const startCreateMpu = (tab: Tab) => {
  // Guard: startRead found no previous row.
  if (slots[tab].pc !== 2) return;
  slots[tab].pc = 3;
};

// startInsert(r): uploads.ts L118-139.
// INSERT OR IGNORE INTO clips(...) SELECT ... WHERE used+size<=LIMIT AND
// total<5000 AND pending<32 (L120-122). OR IGNORE swallows both the quota
// filter (no row selected) and UNIQUE(user_id,job) conflicts (0017 L44).
// changes==0 -> abort the new MPU and re-read the row (pc 4/5, L141-147);
// otherwise reply with destination(id) (pc 8, L158).
export const startInsert = (tab: Tab) => {
  // Guard: request passed the createMultipartUpload await.
  if (slots[tab].pc !== 3) return;
  const job = slots[tab].job;
  const size: Size = job === 1 ? 2 : 1;
  // L121-122: used=sum(size), total=count(*), pending=count(upload_id) over
  // user rows with videoId IS NULL AND deleting=0. total<5000 is always true
  // with at most 3 jobs, so it is omitted here.
  const quotaOk = usedSize() + size <= 3 && pendingRows() < 2;

  if (quotaOk && !rows[job].present) {
    // Bound: at most 2 successful inserts in one run.
    if (nextId > 2) return;
    rows[job] = {
      present: true,
      id: nextId,
      pending: true,
      deleting: false,
      expired: false,
    };
    slots[tab].id = nextId;
    slots[tab].pc = 8;
    nextId++;

    if (slots[tab].orphaned) slots[tab] = emptySlot();
  } else {
    // L141-147: changes==0 -> abort the new MPU and re-read the row. The pc
    // carries the insert-time quota predicate result for I2 on the eventual reply.
    slots[tab].pc = quotaOk ? 5 : 4;
  }
};

// startRenewCreate(r): uploads.ts L83-85: await createMultipartUpload for the
// previous id. This await lets cleanup mark the row before the CAS below.
export const startRenewCreate = (tab: Tab) => {
  if (slots[tab].pc !== 6) return;
  slots[tab].pc = 7;
};

// startRenewCas(r): uploads.ts L86-97: UPDATE clips SET upload_id=?,parts='[]',
// expires=? WHERE id=? AND deleting=0 AND upload_id IS NOT NULL AND expires<=?.
// Success renews the row in place (expires>now) and replies with the id (pc 9);
// if cleanup already marked/deleted it the CAS changes nothing, the new MPU is
// aborted and the reply is 409 "This upload has changed." (pc 10). On success
// the old multipart upload is aborted best-effort (L99-104, not modelled).
export const startRenewCas = (tab: Tab) => {
  if (slots[tab].pc !== 7) return;
  const job = slots[tab].job;

  if (
    rows[job].present &&
    rows[job].id === slots[tab].id &&
    !rows[job].deleting &&
    rows[job].pending &&
    rows[job].expired
  ) {
    rows[job].expired = false;
    slots[tab].pc = 9;
  } else {
    slots[tab].id = 0;
    slots[tab].pc = 10;
  }

  if (slots[tab].orphaned) slots[tab] = emptySlot();
};

// startReRead(r): uploads.ts L141-156: after INSERT OR IGNORE changed nothing,
// await upload.abort(), then SELECT the row by user/job again (L145). If it
// exists, return the shared previous-row answer (including renewal); only when
// no row exists reply 409 "Library full or too many pending saves" (pc 11).
// I2 checks replies a live client receives; an orphaned request's reply is
// discarded, and remove+cleanup can delete the raced row before its re-read.
export const startReRead = (tab: Tab) => {
  if (slots[tab].pc !== 4 && slots[tab].pc !== 5) return;
  const job = slots[tab].job;

  if (rows[job].present) answer(tab, job);
  else {
    if (slots[tab].pc === 5 && !slots[tab].orphaned) falseFull = true;
    slots[tab].pc = 11;
  }

  if (slots[tab].orphaned && slots[tab].pc >= 8) slots[tab] = emptySlot();
};

// startReply(tab): client handles the /start response, edit-upload.ts L128-136,
// L157-160, L161-165. Success sets job.clipId = target.clipId and checkpoints
// (L134-136); 409 throws in checkedFetch (api.ts L155-166), catch sets job.error
// (L157-160) and finally releases the lock (L161-165). If the tab crashed/removed
// while the request was in flight (orphaned), the server side effects stay but the
// reply is not applied to the job.
export const startReply = (tab: Tab) => {
  // Guard: server produced a reply for this slot.
  if (slots[tab].pc < 8) return;
  const job = slots[tab].job;

  if (slots[tab].orphaned || jobs[job].status !== 1) {
    slots[tab] = emptySlot();

    return;
  }

  if (slots[tab].pc < 10) {
    const id = slots[tab].id;

    // I4: a clipId returned by /start must pass the PUT row check (uploads.ts L172):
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
  } else {
    // L157-160: 409 "This upload has changed." or "Library full or too many
    // pending saves." -> catch, lock released.
    jobs[job].clipId = 0;
    locks[job] = -1;
  }

  slots[tab] = emptySlot();
};

// uploadAll(job): sendExport chunk protocol (edit-upload.ts L285-364) and
// PUT /:id (uploads.ts L161-252) as one atomic step.
// The PUT first reads the row with deleting=0 AND (expires IS NULL OR expires>?)
// (uploads.ts L170-177; 404 if absent). If upload_id is already NULL it returns
// {id} immediately (L182); otherwise after the final chunk it runs
// UPDATE clips SET upload_id=NULL,expires=NULL,parts='[]' WHERE id=? AND deleting=0
// (L238-243; 410 if changes==0, L245-248) and returns {id} (L251).
// The client checks receipt.id === clipId and calls progress(100) (edit-upload L356-360).
export const uploadAll = (job: Job) => {
  // Guard: job is being run (lock held by a tab), has a clipId, has not reached 100%.
  if (
    jobs[job].status !== 1 ||
    jobs[job].done ||
    jobs[job].clipId === 0 ||
    jobs[job].percent !== 0
  )
    return;
  const tab = locks[job];

  // Guard: the start reply has been applied and the slot is idle.
  if (tab === -1 || slots[tab].pc !== 0) return;

  if (
    !rows[job].present ||
    rows[job].id !== jobs[job].clipId ||
    rows[job].deleting ||
    rows[job].expired
  ) {
    // uploads.ts L177: 404 "Upload unavailable or expired." -> catch L157-160
    // records an error, finally L161-165 releases the lock.
    jobs[job].clipId = 0;
    locks[job] = -1;

    return;
  }

  // L238-243 final UPDATE: upload_id=NULL, expires=NULL. L182: an already
  // complete row returns {id} without changing the row.
  rows[job].pending = false;
  rows[job].expired = false;
  // edit-upload.ts L356-360: matching receipt -> progress(100).
  jobs[job].percent = 100;
};

// finish(tab): edit-upload.ts L152-156 -> POST /api/library/upload/complete
// (uploads.ts L254-272). The server checks user_id, id, videoId IS NULL,
// upload_id IS NULL, deleting=0 (L260-266; 404 otherwise) and returns the url
// (L268-271). The client sets job.url and checkpoints (L155-156); on failure
// catch sets job.error (L157-160); finally releases the lock (L161-165).
export const finish = (tab: Tab) => {
  // Guard: find the job this tab holds the lock for.
  const job = locks[0] === tab ? 0 : locks[1] === tab ? 1 : locks[2] === tab ? 2 : -1;

  if (job === -1) return;

  if (
    jobs[job].status !== 1 ||
    jobs[job].done ||
    jobs[job].percent !== 100 ||
    jobs[job].clipId === 0
  )
    return;

  // uploads.ts L260-266: ready iff upload_id IS NULL and deleting=0 for this id.
  if (
    rows[job].present &&
    rows[job].id === jobs[job].clipId &&
    !rows[job].pending &&
    !rows[job].deleting
  ) {
    jobs[job].done = true;
    // Once done, runJob returns early (L100) and no action reads clipId.
    jobs[job].clipId = 0;
  }

  // L161-165: lock callback finishes and the Web Lock is released.
  locks[job] = -1;
};

// remove(tab, id): edit-upload.ts L258-270. checkAccount (L259), pause(id)
// (L260 -> L217-221: abort local transfer and broadcast stop to other tabs,
// received at L82-85), then await navigator.locks.request(lock(id), ...) which
// waits until the lock is free (L261-269). Inside the lock it calls
// POST /api/library/upload/cancel (uploads.ts L274-290): UPDATE clips SET
// deleting=1,expires=0 WHERE user_id=? AND job=? AND upload_id IS NOT NULL
// (a pending row only; completed rows are untouched and no row succeeds), then
// deletes the local job and file (L263-266) and refreshes (L269). If the cancel
// call fails the local job stays (no state change), so no state is modelled for
// that failure path.
export const remove = (tab: Tab, job: Job) => {
  // Guard: nothing to remove if the job is not in the queue.
  if (jobs[job].status !== 1) return;
  const holder = locks[job];

  if (holder !== -1) {
    // While a /start request is in flight the holder is awaiting the response
    // and still holds the lock (edit-upload L128-136); pause does not pass the
    // AbortSignal to startEditUpload (api.ts L219-231), so remove waits.
    if (slots[holder].job === job && slots[holder].pc > 0) {
      if (slots[holder].pc < 8) return;
      // A reply already ready is discarded, so its slot is freed immediately.
      slots[holder] = emptySlot();
    }

    locks[job] = -1;
  }

  // L283-287: cancel the pending reservation (upload_id IS NOT NULL).
  if (rows[job].present && rows[job].pending) {
    rows[job].deleting = true;
    rows[job].expired = true;
  }

  // L263-266: delete the local job/file.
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

  // If the server reply is already ready (pc 8-11) it is simply lost; only a
  // request still in the server stages (pc 1-7) stays orphaned until it replies.
  if (slots[tab].pc > 0) {
    if (slots[tab].pc < 8) slots[tab].orphaned = true;
    else slots[tab] = emptySlot();
  }
};

// expire(job): the row's expires timestamp passes (24 hours after insert or
// renewal). Rows are inserted with expires = Date.now() + day (uploads.ts L6,
// L135) and cleanup selects expires<=now (uploads.ts L330). Only pending rows
// have a non-NULL expires; the final UPDATE clears expires (L240). Time passing
// is an environment action.
export const expire = (job: Job) => {
  // Guard: only a live pending row can expire.
  if (
    !rows[job].present ||
    !rows[job].pending ||
    rows[job].expired ||
    rows[job].deleting
  )
    return;

  // A2: a request/reply for this job cannot still be active 24h later.
  for (let t = 0; t < 2; t++)
    if (slots[t].job === job && slots[t].pc !== 0) return;
  rows[job].expired = true;
};

// cleanupMark: uploads.ts cleanup() phase 2 (L327-333), run by the */15 cron
// (wrangler.app.jsonc L25, index.ts L279). UPDATE clips SET deleting=1 WHERE id
// IN (SELECT id FROM clips WHERE expires<=? AND deleting=0 LIMIT 20). With 3
// jobs the LIMIT 20 is never binding. Marks newly expired rows; they are
// deleted by the next run's phase 1 (cleanupDelete).
export const cleanupMark = () => {
  for (let j = 0; j < 3; j++) if (rows[j].expired) rows[j].deleting = true;
};

// cleanupDelete: uploads.ts cleanup() phase 1 (L314-325). Deletes the R2 object
// (L319) and runs DELETE FROM clips WHERE id=? AND deleting=1 (L320-324) for
// rows already marked deleting=1 by an earlier run, a user delete or a cancel
// route. Modelled as removing every deleting row.
export const cleanupDelete = () => {
  for (let j = 0; j < 3; j++) if (rows[j].deleting) rows[j] = emptyRow();
};

// userDelete(job): DELETE /api/clips/:id, web/worker/index.ts L200-224.
// visible = user_id=? AND upload_id IS NULL AND deleting=0 (L103). The first
// DELETE only removes videoId IS NOT NULL rows (L204-210), so an edit row goes
// through UPDATE clips SET deleting=1,expires=0 WHERE visible AND videoId IS NULL
// (L213-218), then removeFile (L221 -> uploads L293-298) deletes the object and
// runs DELETE FROM clips WHERE id=? AND deleting=1 immediately. Modelled as
// removing the row; the storage-failure path (row left deleting=1 for cleanup
// phase 1) is covered by cleanupDelete and not separately modelled.
export const userDelete = (job: Job) => {
  // Guard: row is visible (upload_id IS NULL => !pending, deleting=0).
  if (!rows[job].present || rows[job].pending || rows[job].deleting) return;
  rows[job] = emptyRow();
};


// Tabs 0 and 1 are interchangeable. The view orders them by pc, job, id, and
// the jobs each locks, swapping slots and lock owners when tab 1 sorts first.
// Ties stay as-is; that keeps the quotient sound while collapsing most tab-swap
// pairs.
const flipLock = (v: number) => (v === -1 ? -1 : 1 - v);

/** @view */
export const view = () => {
  if (
    ((slots[0].pc * 3 + slots[0].job) * 3 + slots[0].id) * 8 +
      (locks[0] === 0 ? 1 : 0) +
      (locks[1] === 0 ? 2 : 0) +
      (locks[2] === 0 ? 4 : 0) <=
    ((slots[1].pc * 3 + slots[1].job) * 3 + slots[1].id) * 8 +
      (locks[0] === 1 ? 1 : 0) +
      (locks[1] === 1 ? 2 : 0) +
      (locks[2] === 1 ? 4 : 0)
  )
    return [jobs, rows, locks, slots, nextId, falseFull, badStartId];

  return [
    jobs,
    rows,
    locks.map(flipLock),
    [slots[1], slots[0]],
    nextId,
    falseFull,
    badStartId,
  ];
};

// ---- invariants ------------------------------------------------------------

// I1 quota: pending rows <= PENDING_MAX and sum of row sizes <= LIMIT.
// Matches the INSERT predicate in uploads.ts L121-122 (deleting=0) with scaled
// constants.
export const quota = () => pendingRows() <= 2 && usedSize() <= 3;

// I2 noFalseFull: a "Library full or too many pending saves" reply implies the
// quota predicate (uploads.ts L121-122) really was false when INSERT OR IGNORE
// ran.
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
// expires>now at uploads.ts L172 (deleting=0 and not expired).
export const startIdUsable = () => !badStartId;

// I5 percent===100 implies the server row is complete (upload_id NULL, not
// deleting, not expired) or user-deleted (deleting=1 or row gone).
export const percentCompleteOrDeleted = () => {
  for (let j = 0; j < 3; j++)
    if (
      jobs[j].status === 1 &&
      jobs[j].percent === 100 &&
      rows[j].present &&
      !rows[j].deleting &&
      (rows[j].pending || rows[j].expired)
    )
      return false;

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
