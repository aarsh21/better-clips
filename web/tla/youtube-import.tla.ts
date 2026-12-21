// TLA-ts model of Better Clips' YouTube import: proof rotation and budget.
//
// The worker files import hono via ./hosted, so the logic below is transcribed
// from the implementation with a source citation on every action and guard:
//   web/worker/import.ts L27-54    POST /api/library/import      -> startImport
//   web/worker/import.ts L55-179   POST /api/library/import/:id  -> importRead,
//                                  importBudget, importFetch, importRecheck
//   web/worker/index.ts L148-181   GET /api/clips/:id            -> editorLoad
//   web/src/components/youtube-source.tsx L39-51, L88-95         -> shownProof / paste
//   web/src/components/edit-clip.tsx L448-450                    -> shownProof
//   web/migrations/0017_private_library.sql L57-61               -> imports UNIQUE(user_id,videoId)
//   web/importer/download.py L43-50                              -> description must contain proof
//
// Scaled bounds: 2 tabs, 2 videos, proof tokens 1..3, import-row cap 2 (for 30),
// import budget 2 per 10-minute window (for 12), 2 request slots, 2 windows.

type Video = "v1" | "v2";

type Tab = "t1" | "t2";

type SlotId = "s1" | "s2";

type Proof = 0 | 1 | 2 | 3; // 0 = no proof; 1..3 stand for the proof strings

type VideoOrNone = "none" | "v1" | "v2";

type Pc = "idle" | "read" | "budgeted" | "fetched" | "streamed";

type ImportRow = {
  present: boolean;
  id: 0 | 1 | 2;
  proof: Proof;
  expired: boolean;
};

// imports table: imports[video] = {id, proof, expired}
// (migrations/0017_private_library.sql L57-61, UNIQUE(user_id,videoId) at L60)
type Imports = { v1: ImportRow; v2: ImportRow };

const imports: Imports = {
  v1: { present: false, id: 0, proof: 0, expired: false },
  v2: { present: false, id: 0, proof: 0, expired: false },
};

// users.import_window / users.import_count (migrations/0017 L13-14)
type Users = { window: 0 | 1; count: 0 | 1 | 2 };

const users: Users = { window: 0, count: 0 };

// current 10-minute slot: Math.floor(Date.now() / 600_000) (import.ts L83)
let clock: 0 | 1 = 0;

// what each browser tab shows and which video that proof is for
type ShownVideo = { t1: VideoOrNone; t2: VideoOrNone };

const shownVideo: ShownVideo = { t1: "none", t2: "none" };

type ShownProof = { t1: Proof; t2: Proof };

const shownProof: ShownProof = { t1: 0, t2: 0 };

// proofs the user pasted into the YouTube description
type Description = { p1: boolean; p2: boolean; p3: boolean };

const description: Description = {
  p1: false,
  p2: false,
  p3: false,
};

// One slot per in-flight POST /api/library/import/:id request; holds the pc and
// what the request read: source = await eligible() (import.ts L79).
type ReqSlot = {
  pc: Pc;
  sourceId: 0 | 1 | 2;
  sourceVideo: VideoOrNone;
  sourceProof: Proof;
  recheckVideo: VideoOrNone;
  recheckProof: Proof;
};

type Slots = { s1: ReqSlot; s2: ReqSlot };

const slots: Slots = {
  s1: {
    pc: "idle",
    sourceId: 0,
    sourceVideo: "none",
    sourceProof: 0,
    recheckVideo: "none",
    recheckProof: 0,
  },
  s2: {
    pc: "idle",
    sourceId: 0,
    sourceVideo: "none",
    sourceProof: 0,
    recheckVideo: "none",
    recheckProof: 0,
  },
};

// set when startImport returns 429 for a video that already has an import row
const refusedExisting: boolean = false;

// ---- pure helpers ----

// count(*) FROM imports WHERE user_id=? (import.ts L38)
const importCount = () =>
  (imports.v1.present ? 1 : 0) + (imports.v2.present ? 1 : 0);

// "better-clips:" + crypto.randomUUID().replaceAll("-","") (import.ts L45): a
// fresh proof distinct from the target row's old proof and the other video's
// current proof, so current proofs stay unique like UUIDs.
const freshProof = (video: Video): Proof => {
  const selfProof = video === "v1" ? imports.v1.proof : imports.v2.proof;
  const selfPresent = video === "v1" ? imports.v1.present : imports.v2.present;
  const otherProof = video === "v1" ? imports.v2.proof : imports.v1.proof;
  const otherPresent = video === "v1" ? imports.v2.present : imports.v1.present;

  if ((!selfPresent || selfProof !== 1) && (!otherPresent || otherProof !== 1))
    return 1;

  if ((!selfPresent || selfProof !== 2) && (!otherPresent || otherProof !== 2))
    return 2;

  return 3;
};

// importer/download.py L43-50: proof must be a line of the description
const proofInDescription = (proof: Proof) =>
  (proof === 1 && description.p1) ||
  (proof === 2 && description.p2) ||
  (proof === 3 && description.p3);

// youtube-source.tsx L88-95 and edit-clip.tsx L448-450 render the tab's proof;
// index.ts L159 returns the current imports.proof for that video.
const shownMatchesDb = (video: VideoOrNone, proof: Proof): boolean => {
  if (video === "none") return true;

  if (video === "v1") return imports.v1.present && imports.v1.proof === proof;

  return imports.v2.present && imports.v2.proof === proof;
};

// import.ts L163-171: streaming requires the recheck to match the source
const streamOk = (slot: SlotId): boolean =>
  slots[slot].pc !== "streamed" ||
  (slots[slot].recheckVideo === slots[slot].sourceVideo &&
    slots[slot].recheckProof === slots[slot].sourceProof);

// ---- actions ----

// import.ts L27-54: POST /api/library/import
// INSERT INTO imports(id,user_id,videoId,proof,expires) SELECT ?1,?2,?3,?4,?5
// WHERE (SELECT count(*) FROM imports WHERE user_id=?2)<30
// OR EXISTS(SELECT 1 FROM imports WHERE user_id=?2 AND videoId=?3)
// ON CONFLICT(user_id,videoId) DO UPDATE SET expires=excluded.expires
// RETURNING id,proof
export const startImport = (tab: Tab, video: Video) => {
  // guard: WHERE count(*)<30 OR EXISTS(row for this user and videoId)
  // (import.ts L38-39), scaled 30 -> 2: an existing row always passes; new
  // videos stay capped at 2.
  if (importCount() < 2 || imports[video].present) {
    if (imports[video].present) {
      // ON CONFLICT(user_id,videoId) DO UPDATE SET expires=excluded.expires
      // (import.ts L40): id and proof are kept, expires is refreshed;
      // RETURNING id,proof (L40) returns the existing proof.
      imports[video].expired = false;
      shownVideo[tab] = video;
      shownProof[tab] = imports[video].proof;
    } else {
      // new row; proof and expires=Date.now()+3600000 (import.ts L46-47);
      // id is crypto.randomUUID() (import.ts L43)
      const proof = freshProof(video);
      imports[video].id = importCount() === 0 ? 1 : 2;
      imports[video].present = true;
      imports[video].proof = proof;
      imports[video].expired = false;
      shownVideo[tab] = video;
      shownProof[tab] = proof;
    }
  }
  // else: WHERE yields no row (new video at the cap), result is null and the
  // route returns 429 (import.ts L51-53); refusedExisting stays false.
};

// index.ts L148-181 (imports fallback L158-180): GET /api/clips/:id
// SELECT videoId,proof FROM imports WHERE user_id=? AND id=? AND expires>?
// (L159-161); 404 if absent/expired (L164-165). edit-clip.tsx L448-450 shows
// clip.proof.
export const editorLoad = (tab: Tab) => {
  if (shownVideo[tab] === "v1") {
    // guard: expires>? (index.ts L159)
    if (imports.v1.present && !imports.v1.expired) {
      shownProof[tab] = imports.v1.proof;
    } else {
      // 404 (index.ts L164-165): the editor shows no proof
      shownVideo[tab] = "none";
      shownProof[tab] = 0;
    }
  } else if (shownVideo[tab] === "v2") {
    if (imports.v2.present && !imports.v2.expired) {
      shownProof[tab] = imports.v2.proof;
    } else {
      shownVideo[tab] = "none";
      shownProof[tab] = 0;
    }
  }
};

// youtube-source.tsx L88-95 (result.proof rendered and copied) and
// edit-clip.tsx L448-450 (clip.proof rendered): the user pastes the proof the
// tab shows into the YouTube description. shownProof 0 shows nothing.
export const paste = (tab: Tab) => {
  if (shownProof[tab] === 1) description.p1 = true;
  else if (shownProof[tab] === 2) description.p2 = true;
  else if (shownProof[tab] === 3) description.p3 = true;
};

// import.ts L79: const source = await eligible()
// SELECT videoId,proof,NULL AS channelId FROM imports WHERE id=?1 AND
// user_id=?2 AND expires>?3 (L73)
export const importRead = (slot: SlotId, tab: Tab) => {
  // request-slot scheduling guard: a slot carries one request at a time
  if (slots[slot].pc !== "idle" && slots[slot].pc !== "streamed") return;

  if (shownVideo[tab] === "v1") {
    // guard: row exists and expires>now (import.ts L73)
    if (imports.v1.present && !imports.v1.expired) {
      slots[slot].pc = "read";
      slots[slot].sourceId = imports.v1.id;
      slots[slot].sourceVideo = "v1";
      slots[slot].sourceProof = imports.v1.proof;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    } else {
      // !source -> 404 (import.ts L81-82)
      slots[slot].pc = "idle";
      slots[slot].sourceId = 0;
      slots[slot].sourceVideo = "none";
      slots[slot].sourceProof = 0;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    }
  } else if (shownVideo[tab] === "v2") {
    if (imports.v2.present && !imports.v2.expired) {
      slots[slot].pc = "read";
      slots[slot].sourceId = imports.v2.id;
      slots[slot].sourceVideo = "v2";
      slots[slot].sourceProof = imports.v2.proof;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    } else {
      slots[slot].pc = "idle";
      slots[slot].sourceId = 0;
      slots[slot].sourceVideo = "none";
      slots[slot].sourceProof = 0;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    }
  }
};

// import.ts L83-98: const slot = Math.floor(Date.now() / 600_000) (L83);
// UPDATE users SET import_window=?1,
// import_count=CASE WHEN import_window=?1 THEN import_count+1 ELSE 1 END
// WHERE id=?2 AND (import_window<>?1 OR import_count<12) (L87-89)
export const importBudget = (slot: SlotId) => {
  // request-slot scheduling guard
  if (slots[slot].pc !== "read") return;

  if (users.window !== clock) {
    // import_window<>?1 branch: window=slot, count=1 (import.ts L87-89)
    users.window = clock;
    users.count = 1;
    slots[slot].pc = "budgeted";
  } else if (users.count < 2) {
    // import_window=?1 AND import_count<12 branch, scaled 12 -> 2
    users.count = users.count + 1;
    slots[slot].pc = "budgeted";
  } else {
    // WHERE false -> budget.meta.changes === 0 -> 429 (import.ts L94-98)
    slots[slot].pc = "idle";
    slots[slot].sourceId = 0;
    slots[slot].sourceVideo = "none";
    slots[slot].sourceProof = 0;
    slots[slot].recheckVideo = "none";
    slots[slot].recheckProof = 0;
  }
};

// import.ts L100-159: fetch(service.url, body: {videoId: source.videoId,
// proof: source.proof}) (L107-111). The importer accepts only when the
// description contains source.proof (importer/download.py L43-50); the route
// rejects non-200 with 422 (import.ts L145-153) and cancels the body (L131).
export const importFetch = (slot: SlotId) => {
  // request-slot scheduling guard
  if (slots[slot].pc !== "budgeted") return;

  // guard: description contains source.proof (download.py L43-50)
  if (proofInDescription(slots[slot].sourceProof)) {
    slots[slot].pc = "fetched";
  } else {
    // 422 (import.ts L131-153): request ends; the budget is not refunded
    slots[slot].pc = "idle";
    slots[slot].sourceId = 0;
    slots[slot].sourceVideo = "none";
    slots[slot].sourceProof = 0;
    slots[slot].recheckVideo = "none";
    slots[slot].recheckProof = 0;
  }
};

// import.ts L161-171: const current = await eligible() (L161);
// if current?.videoId !== source.videoId || current.proof !== source.proof ||
// current.channelId !== source.channelId -> cancel body and 409 (L163-171);
// else c.body(response.body) streams the video (L173-178).
export const importRecheck = (slot: SlotId) => {
  // request-slot scheduling guard
  if (slots[slot].pc !== "fetched") return;

  if (
    imports.v1.present &&
    imports.v1.id === slots[slot].sourceId &&
    !imports.v1.expired
  ) {
    // current = {videoId:"v1", proof:imports.v1.proof}; compare L163-167
    if (
      slots[slot].sourceVideo === "v1" &&
      slots[slot].sourceProof === imports.v1.proof
    ) {
      slots[slot].recheckVideo = "v1";
      slots[slot].recheckProof = imports.v1.proof;
      slots[slot].pc = "streamed"; // c.body(response.body) L173-178
    } else {
      // 409: response.body.cancel() (import.ts L163-171)
      slots[slot].pc = "idle";
      slots[slot].sourceId = 0;
      slots[slot].sourceVideo = "none";
      slots[slot].sourceProof = 0;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    }
  } else if (
    imports.v2.present &&
    imports.v2.id === slots[slot].sourceId &&
    !imports.v2.expired
  ) {
    if (
      slots[slot].sourceVideo === "v2" &&
      slots[slot].sourceProof === imports.v2.proof
    ) {
      slots[slot].recheckVideo = "v2";
      slots[slot].recheckProof = imports.v2.proof;
      slots[slot].pc = "streamed";
    } else {
      slots[slot].pc = "idle";
      slots[slot].sourceId = 0;
      slots[slot].sourceVideo = "none";
      slots[slot].sourceProof = 0;
      slots[slot].recheckVideo = "none";
      slots[slot].recheckProof = 0;
    }
  } else {
    // current is null (row expired/gone) -> current?.videoId !== source.videoId
    // -> 409 (import.ts L163-171)
    slots[slot].pc = "idle";
    slots[slot].sourceId = 0;
    slots[slot].sourceVideo = "none";
    slots[slot].sourceProof = 0;
    slots[slot].recheckVideo = "none";
    slots[slot].recheckProof = 0;
  }
};

// The row's expires passes, so expires>now fails in eligible() (import.ts L73)
// and in the editor GET (index.ts L159). cleanup() (uploads.ts L221-229) is not
// modelled, so the expired row still counts toward the import cap.
export const expire = (video: Video) => {
  if (!imports[video].present || imports[video].expired) return;
  imports[video].expired = true;
};

// The 10-minute budget window advances: Math.floor(Date.now()/600_000)
// (import.ts L83). Bounded to two windows.
export const slotAdvance = () => {
  if (clock === 1) return;
  clock = 1;
};

// ---- invariants ----

// M1: any proof a tab shows equals the current DB proof for that video.
export const M1 = () =>
  shownMatchesDb(shownVideo.t1, shownProof.t1) &&
  shownMatchesDb(shownVideo.t2, shownProof.t2);

// M2: re-requesting an existing video is never refused with 429.
export const M2 = () => !refusedExisting;

// M3: import_count <= budget per window.
export const M3 = () => users.count <= 2;

// M4: a video streams only if the recheck saw the same source.
export const M4 = () => streamOk("s1") && streamOk("s2");
