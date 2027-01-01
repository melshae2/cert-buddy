/**
 * Cert Buddy storage layer.
 *
 * Single-key blob in chrome.storage.local. No backend, no login, no sync.
 * Loaded as a classic script by both the content script and the popup, so it
 * hangs off globalThis instead of using ES module exports.
 */
(function (root) {
  const KEY = 'certbuddy.v1';
  // The agreement to save, kept apart from the data: {v: 1, agreed: bool}.
  const CONSENT_KEY = 'certbuddy.consent';
  // One wording for the popup, the dashboard and the in-page notice.
  const NOTICE = {
    title: 'Save your missed questions?',
    body: [
      'Cert Buddy saves practice questions, your answers, the results, how sure you said you were, time taken, page addresses and your notes.',
      'It keeps them in this browser only. Nothing is sent anywhere.',
      'To delete them, use Delete on a record or Delete everything in the Data tab. You can turn saving off at any time.'
    ]
  };

  // Bumped whenever the stored agreement changes, so a save that is between
  // its check and its write sees a withdrawal made elsewhere.
  let consentChanges = 0;
  const storageEvents = globalThis.chrome && chrome.storage && chrome.storage.onChanged;
  if (storageEvents && storageEvents.addListener) {
    storageEvents.addListener((changes, area) => {
      if (area === 'local' && changes[CONSENT_KEY]) consentChanges++;
    });
  }

  /** 'agreed', 'declined' or 'unasked'. Anything doubtful is 'unasked'. */
  async function getConsent() {
    try {
      const value = (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
      if (value && value.v === 1 && value.agreed === true) return 'agreed';
      if (value && value.v === 1 && value.agreed === false) return 'declined';
    } catch (e) {
      console.debug('[Cert Buddy] could not read the agreement', e);
    }
    return 'unasked';
  }

  function notAgreed() {
    const err = new Error('Saving is off. Agree to saving first.');
    err.name = 'CertBuddyNotAgreed';
    return err;
  }

  const DB_VERSION = 2;
  const emptyDb = () => ({
    version: DB_VERSION,
    misses: [],
    // Passive outcome log (Correct/Incorrect banner detections) — one record
    // per question fingerprint, independent of the miss log. See
    // Store.logOutcome / Store.setConfidence.
    outcomes: [],
    // Periodic in-storage copies of `misses` (and, from v2, `outcomes`),
    // written by snapshotIfDue(). These guard against a corrupted write
    // clobbering the live data — they do NOT survive a profile wipe or
    // extension removal, same as everything else in chrome.storage.local.
    // Export JSON is still the only real backup.
    backups: [],
    settings: {
      autoTag: true,
      hiddenHosts: [],
      lastExportAt: 0,
      // Capture mode, v0.21.0 — 'quick' (default: zero mandatory
      // interaction) or 'deep' (v0.20.0's pre-submit gate + full toasts).
      // read() Object.assigns these defaults over whatever's actually
      // stored, so a legacy settings blob (this key absent entirely) picks
      // up 'quick' the same way autoTag/hiddenHosts already do.
      mode: 'quick'
    }
  });

  function newId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  /**
   * Stable key for "is this the same question I've seen before?".
   * Normalises away option letters, whitespace and punctuation, then hashes
   * the first 300 characters. Empty questions get no fingerprint.
   */
  function fingerprint(question) {
    const norm = String(question || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 300);
    if (norm.length < 25) return ''; // too short to match on confidently
    let h = 5381;
    for (let i = 0; i < norm.length; i++) h = ((h << 5) + h + norm.charCodeAt(i)) | 0;
    return 'fp' + (h >>> 0).toString(36) + norm.length.toString(36);
  }

  /**
   * Reasons collapsed from 7 buckets to 3 (see taxonomy.js REASONS) after
   * reviewing real capture data. Old records keep their legacy id in
   * storage; this maps it to the new taxonomy on the way OUT of storage so
   * the UI never has to know the old ids existed. Unrecognised/empty values
   * fall through to ''.
   */
  // NOTE: the literal string 'didnt-know' is ALSO, separately, a confidence
  // enum value (see the Miss/Outcome typedefs below) — chosen on the
  // wrong-answer dialect of the outcomes.js toast. Two unrelated fields
  // (m.reason here vs. m/o.confidence) happen to share a spelling; there is
  // no collision in stored data, and this map is never consulted for
  // confidence values (migrateReason/LEGACY_REASON_MAP only ever look at
  // `reason`). Kept as a coincidence worth a comment, not a bug.
  const LEGACY_REASON_MAP = {
    'didnt-know': 'never-learned',
    'confused-two': 'never-learned',
    'fact-recall': 'no-recall',
    'narrowed-wrong': 'no-recall',
    'misread': 'misread',
    'missed-constraint': 'misread',
    'careless': 'misread'
  };
  const REASON_IDS = new Set(['never-learned', 'no-recall', 'misread']);
  function migrateReason(reason) {
    if (!reason) return '';
    if (REASON_IDS.has(reason)) return reason;
    return LEGACY_REASON_MAP[reason] || '';
  }

  /**
   * Older records predate `attempts` / `fp` / `shaky`, and older reasons
   * predate the 3-bucket taxonomy; fill/migrate them in on the way out.
   */
  function normalizeMiss(m) {
    const attempts = Array.isArray(m.attempts) && m.attempts.length ? m.attempts : [m.ts];
    // Records that already have array fields (post-feature captures) keep
    // them EXACTLY as stored — never re-derived from yourAnswer/correctAnswer
    // even if those joined strings were hand-edited later (the popup's
    // inline editor patches the joined strings but not the arrays; see
    // tagger.js's save() comment). Only genuinely legacy records (missing
    // the array fields entirely) get the split-backfill.
    const yourAnswers = Array.isArray(m.yourAnswers) ? m.yourAnswers : splitJoined(m.yourAnswer);
    const correctAnswers = Array.isArray(m.correctAnswers) ? m.correctAnswers : splitJoined(m.correctAnswer);
    const selectCount = m.selectCount || correctAnswers.length || 1;
    // A hand-edited or damaged import can carry any type here, and the popup
    // loops over it as a list of topic ids.
    const topics = [].concat(m.topics || []).filter((t) => typeof t === 'string');
    return {
      ...m,
      ...(m.topics === undefined ? null : { topics }),
      attempts,
      fp: m.fp || fingerprint(m.question),
      fact: m.fact || '',
      disc: m.disc || '',
      reason: migrateReason(m.reason),
      shaky: !!m.shaky,
      rights: Array.isArray(m.rights) ? m.rights : [],
      yourAnswers,
      correctAnswers,
      selectCount,
      partial: computePartial(yourAnswers, correctAnswers, selectCount),
      // Legacy records predate `triaged` entirely — infer it from whether the
      // capture already carried a classification (a reason and/or a fact).
      // Records that already have the field (including explicit `false` from
      // a quick-save) pass through untouched.
      triaged: m.triaged !== undefined ? !!m.triaged : !!(m.reason || m.fact),
      // 'knew' | 'narrowed' | 'guessed' | 'memorized' | 'intuition' |
      // 'didnt-know' | 'slip' | null. Backfilled from the outcome toast (see
      // addMiss) — records that predate confidence just get null.
      // Migration: the toast's second button used to be labeled/valued
      // 'unsure' — old records on disk still carry that literal string, so
      // it's mapped to the current 'narrowed' here on every read instead of
      // being rewritten in storage.
      confidence: m.confidence === 'unsure' ? 'narrowed' : (m.confidence ?? null),
      // Which regime this record's confidence was captured under — 'pre'
      // (submit-gate toast, v0.20.0) or 'post' (today's after-reveal
      // toast). Legacy records and never-rated records both get null.
      confAt: m.confAt === 'pre' || m.confAt === 'post' ? m.confAt : null,
      // Numeric 1-10 self-rating from the same toast's stage-2 scale,
      // independent of (and addable alongside) the confidence bucket above.
      // Older records predate the field entirely — backfilled to null, no
      // migration table needed since it never had a different shape.
      confNum: m.confNum ?? null,
      // Which numbered question this was on a randomized bank ("Question 7
      // of 75"), captured by Adapters.parseQuestionNumber at extraction
      // time. Metadata only — NOT part of the fingerprint (numbering is
      // session-local, see addMiss's own comment) — older records predate
      // the field entirely, backfilled to null.
      qnum: m.qnum ?? null,
      qtotal: m.qtotal ?? null,
      // Per-question timer, v0.19.0; legacy records null.
      seconds: Number.isFinite(m.seconds) ? m.seconds : null,
      // Which capture mode this record was made under, v0.21.0 — 'quick' |
      // 'deep'; legacy/unrecognised records get null (see normalizeMode).
      mode: m.mode === 'quick' || m.mode === 'deep' ? m.mode : null
    };
  }

  /**
   * Same 'unsure' -> 'narrowed' confidence migration as normalizeMiss, for
   * outcome records — plus a confNum presence backfill, applied
   * unconditionally (unlike the confidence migration, which only fires on
   * the literal legacy value) since older records predate the field
   * entirely rather than having stored it under an old name.
   */
  function normalizeOutcome(o) {
    if (!o) return o;
    const confidence = o.confidence === 'unsure' ? 'narrowed' : o.confidence;
    const yourAnswers = Array.isArray(o.yourAnswers) ? o.yourAnswers : splitJoined(o.yourAnswer);
    const correctAnswers = Array.isArray(o.correctAnswers) ? o.correctAnswers : splitJoined(o.correctAnswer);
    const selectCount = o.selectCount || correctAnswers.length || 1;
    return {
      ...o,
      confidence,
      // Same confAt semantics as normalizeMiss above (v0.20.0; legacy null).
      confAt: o.confAt === 'pre' || o.confAt === 'post' ? o.confAt : null,
      confNum: o.confNum ?? null,
      qnum: o.qnum ?? null,
      qtotal: o.qtotal ?? null,
      // Per-question timer, v0.19.0; legacy records null.
      seconds: Number.isFinite(o.seconds) ? o.seconds : null,
      // Which capture mode this record was made under, v0.21.0 — 'quick' |
      // 'deep'; legacy/unrecognised records get null (see normalizeMode).
      mode: o.mode === 'quick' || o.mode === 'deep' ? o.mode : null,
      yourAnswers,
      correctAnswers,
      selectCount,
      partial: computePartial(yourAnswers, correctAnswers, selectCount)
    };
  }

  /**
   * Fill `record.confidence` from the outcome log entry with a matching fp,
   * but ONLY if the record doesn't already have one — this is the "join at
   * capture time" the miss/outcome logs share. Mutates `record` in place;
   * `db` must already be loaded (not re-read here, callers are mid-write).
   */
  function joinConfidenceFromOutcome(record, db) {
    if (record.confidence !== null && record.confidence !== undefined) return;
    if (!record.fp) return;
    const outcome = db.outcomes.find((o) => o.fp === record.fp);
    if (outcome && outcome.confidence !== null && outcome.confidence !== undefined) {
      record.confidence = outcome.confidence;
      if (outcome.confAt === 'pre' || outcome.confAt === 'post') record.confAt = outcome.confAt;
    }
  }

  /**
   * Same idea as joinConfidenceFromOutcome, for the numeric confNum field —
   * kept as a parallel function rather than folded into the one above so
   * neither field's join can accidentally gate on the other's presence.
   */
  function joinConfNumFromOutcome(record, db) {
    if (record.confNum !== null && record.confNum !== undefined) return;
    if (!record.fp) return;
    const outcome = db.outcomes.find((o) => o.fp === record.fp);
    if (outcome && outcome.confNum !== null && outcome.confNum !== undefined) {
      record.confNum = outcome.confNum;
    }
  }

  /**
   * Pure clamp for Store.setConfNum: any finite input rounds to the nearest
   * integer and clamps into 1..10; anything non-numeric (NaN, Infinity,
   * undefined, a non-numeric string) returns null so a bad call is a silent
   * no-op rather than storing garbage. Exposed on Store (like
   * migrateReason/fingerprint) purely so tests/test.html can exercise the
   * clamping rule directly, without a chrome.storage round trip.
   */
  function clampConfNum(n) {
    // Number(null) and Number('') are 0 — finite, so they'd clamp to a
    // phantom 1. Empty-ish inputs are explicit no-ops.
    if (n === null || n === undefined || n === '') return null;
    const num = Number(n);
    if (!Number.isFinite(num)) return null;
    return Math.min(10, Math.max(1, Math.round(num)));
  }

  /**
   * Pure normalizer for the capture-mode setting, v0.21.0: 'quick' (the
   * new default — zero mandatory interaction) or 'deep' (v0.20.0's
   * pre-submit gate + full toasts, unchanged). Anything else — an
   * unrecognised string, a legacy settings blob with no `mode` key at all,
   * null/undefined — normalizes to 'quick', the fail-open direction (a
   * broken/unknown mode should never silently gate the user's exam behind
   * a blocking toast). Exposed on Store so tests/test.html can exercise it
   * directly, same reasoning as clampConfNum/migrateReason.
   */
  function normalizeMode(v) {
    return v === 'deep' ? 'deep' : 'quick';
  }

  /**
   * Backfill helper: splits a legacy joined-string answer field (' | '
   * separated) into an array, for records that predate yourAnswers/
   * correctAnswers entirely. Trims each piece; a blank/whitespace-only
   * string is `[]`, a string with no ' | ' delimiter is a one-element array.
   */
  function splitJoined(s) {
    const trimmed = String(s || '').trim();
    if (!trimmed) return [];
    return trimmed.split(' | ').map((p) => p.trim());
  }

  /**
   * Pure partial-credit calculator: how many of the correct answers are also
   * in `yours` (trimmed-exact set intersection — order-independent, no
   * double-counting), out of `of` = max(selectCount, corrects.length) so a
   * bad/stale selectCount can never under-report the real number of correct
   * options. Returns null (not a {got:0,of:0}-style zero object) whenever
   * `of` <= 1 — a single-answer question has nothing "partial" to report,
   * and every caller must treat null as "don't render a pill" rather than
   * as a real 0/1 result. Exposed on Store so tests/test.html can exercise
   * it directly, same reasoning as clampConfNum/migrateReason.
   */
  function computePartial(yours, corrects, selectCount) {
    const correctsArr = Array.isArray(corrects) ? corrects : [];
    const yoursArr = Array.isArray(yours) ? yours : [];
    const of = Math.max(Number(selectCount) || 0, correctsArr.length);
    if (of <= 1) return null;
    const yourSet = new Set(yoursArr.map((s) => String(s || '').trim()).filter(Boolean));
    const correctSet = new Set(correctsArr.map((s) => String(s || '').trim()).filter(Boolean));
    let got = 0;
    for (const c of correctSet) if (yourSet.has(c)) got++;
    return { got, of };
  }

  const isRecord = (r) => !!r && typeof r === 'object';
  const list = (x) => (Array.isArray(x) ? x : []);
  const fpOf = (m) => m.fp || fingerprint(m.question);

  // What deleteMiss took, by id, in memory only: Undo dies with the page.
  const deleted = new Map();

  const blank = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

  /** A deleted record (or answer-log entry) joined with one saved since. */
  function mergeBack(old, now) {
    const merged = { ...old };
    for (const [k, v] of Object.entries(now)) if (!blank(v) || !(k in old)) merged[k] = v;
    const times = (k) => [...new Set([...list(old[k]), ...list(now[k])])].sort((a, b) => a - b);
    for (const k of ['attempts', 'rights']) if (old[k] || now[k]) merged[k] = times(k);
    for (const k of ['notes', 'fact']) {
      if (old[k] && now[k] && old[k] !== now[k]) merged[k] = old[k] + ' · ' + now[k];
    }
    merged.ts = Math.max(old.ts || 0, now.ts || 0);
    if ('triaged' in merged) merged.triaged = !!(old.triaged || now.triaged);
    return merged;
  }

  // Merge imported duplicates, preferring the newest record.
  function mergeImportedMiss(local, imported) {
    const newer = (imported.ts ?? 0) > (local.ts ?? 0) ? imported : local;
    const older = newer === local ? imported : local;
    const merged = { ...local, ...imported };

    // Preserve non-empty values, including false and zero.
    for (const key of Object.keys(merged)) {
      merged[key] =
        blank(newer[key]) && !blank(older[key])
          ? older[key]
          : newer[key];
    }

    // Keep related fields together.
    const groups = [
      ['yourAnswer', 'yourAnswers'],
      ['correctAnswer', 'correctAnswers', 'selectCount'],
      ['confidence', 'confNum', 'confAt']
    ];

    for (const keys of groups) {
      const dataKeys = keys.filter((key) => key !== 'selectCount');
      const hasNewerData = dataKeys.some((key) => !blank(newer[key]));
      const hasOlderData = dataKeys.some((key) => !blank(older[key]));
      const source = !hasNewerData && hasOlderData ? older : newer;

      for (const key of keys) {
        merged[key] = source[key];
      }
    }

    // Merge and deduplicate timestamps.
    for (const key of ['attempts', 'rights']) {
      merged[key] = [...new Set([
        ...list(local[key]),
        ...list(imported[key])
      ])].sort((a, b) => a - b);
    }

    // Preserve unique topics.
    merged.topics = [...new Set([
      ...list(local.topics),
      ...list(imported.topics)
    ])];

    // Preserve notes without duplicating content.
    merged.notes = typeof local.notes === 'string' ? local.notes : '';

    if (
      typeof imported.notes === 'string' &&
      imported.notes &&
      !merged.notes.includes(imported.notes)
    ) {
      merged.notes = [merged.notes, imported.notes]
        .filter(Boolean)
        .join('\n\n');
    }

    // Preserve identity and classification.
    merged.id = local.id;
    merged.ts = Math.max(local.ts || 0, imported.ts || 0);
    merged.triaged = !!(local.triaged || imported.triaged);

    // Recalculate partial credit.
    merged.partial = computePartial(
      merged.yourAnswers,
      merged.correctAnswers,
      merged.selectCount
    );

    return merged;
  }

  /**
   * Parse and check a backup. The preview and the import both start here, so
   * they accept the same files. JSON.parse quotes the text it failed on, which
   * could be question text, so its message is replaced.
   */
  function parseBackup(text) {
    let incoming;
    try {
      incoming = JSON.parse(text);
    } catch (e) {
      throw new Error('Not a valid JSON file.');
    }
    if (!incoming || !Array.isArray(incoming.misses)) {
      throw new Error('Not a Cert Buddy export (no "misses" array).');
    }
    if (incoming.version > DB_VERSION) {
      throw new Error('This backup needs a newer version of Cert Buddy. Update the extension and try again.');
    }
    return incoming;
  }

  /** Merge a parsed backup into `db` in memory and count what changed. */
  function mergeBackup(db, incoming) {
    let added = 0;
    let merged = 0;

    for (const m of incoming.misses) {
      if (!isRecord(m) || Array.isArray(m)) continue;

      // Normalize older records before matching.
      const record = normalizeMiss(m);

      // Match by ID first, then by fingerprint.
      let index = record.id
        ? db.misses.findIndex((x) => x.id === record.id)
        : -1;

      if (index === -1 && record.fp) {
        index = db.misses.findIndex((x) => x.fp === record.fp);
      }

      if (index !== -1) {
        const existing = db.misses[index];

        // Preserve identical records without rewriting their history.
        if (JSON.stringify(existing) === JSON.stringify(record)) {
          continue;
        }

        const combined = mergeImportedMiss(existing, record);

        // Skip imports that do not change the record.
        if (JSON.stringify(existing) === JSON.stringify(combined)) {
          continue;
        }

        db.misses[index] = combined;
        merged++;
      } else {
        // Preserve the history of newly imported records.
        db.misses.push({
          ...record,
          id: record.id || newId()
        });

        added++;
      }
    }

    db.misses.sort((a, b) => (b.ts || 0) - (a.ts || 0));

    const incomingOutcomes = Array.isArray(incoming.outcomes) ? incoming.outcomes : [];
    const seenFp = new Set(db.outcomes.map((o) => o.fp));
    let outcomesAdded = 0;

    for (const o of incomingOutcomes) {
      if (!o || !o.fp || seenFp.has(o.fp)) continue;
      db.outcomes.push({ ...o, id: o.id || newId() });
      seenFp.add(o.fp);
      outcomesAdded++;
    }

    return {
      added,
      merged,
      skipped: incoming.misses.length - added - merged,
      outcomesAdded,
      outcomesSkipped: incomingOutcomes.length - outcomesAdded
    };
  }

  async function read() {
    const bag = await chrome.storage.local.get(KEY);
    const db = bag[KEY];
    if (!db || typeof db !== 'object') return emptyDb();
    // Fill in anything an older/partial blob is missing.
    const merged = Object.assign(emptyDb(), db, {
      misses: (db.misses || []).filter(isRecord).map(normalizeMiss),
      outcomes: (db.outcomes || []).filter(isRecord).map(normalizeOutcome),
      backups: db.backups || [],
      settings: Object.assign(emptyDb().settings, db.settings || {})
    });
    // Retired seam: `notes` used to be a reserved-but-unused top-level array
    // (nothing ever wrote to it). Object.assign above copies it straight
    // through from `db` if an old blob still carries the key — drop it here
    // so it never survives a write. Tolerating the key on READ, dropping it
    // on WRITE, is the whole migration; there's no data to preserve.
    delete merged.notes;
    // v1 -> v2 added `outcomes` (backfilled above) — nothing to transform on
    // the miss records themselves, so the migration is just the version bump.
    if (!merged.version || merged.version === 1) merged.version = 2;
    return merged;
  }

  /**
   * Writes `db` to chrome.storage.local. A write failure here is silent data
   * loss unless we surface it — chrome.storage.local.set can fail two ways:
   * the promise it returns rejects (the normal MV3 path), or it resolves but
   * leaves chrome.runtime.lastError set (the older callback-API failure
   * signal, kept here defensively in case any environment still uses it).
   * Both are checked.
   *
   * The only failure we can recover from automatically is quota exhaustion
   * (chrome.storage.local's ~10MB cap): `backups` is the biggest single
   * thing under our control, so dropping the OLDEST entry (backups[0] is
   * newest, see snapshotIfDue) and retrying is a reasonable
   * self-repair, repeated until it fits. If it still fails with no backups
   * left, the error is re-thrown so every caller
   * (they all already `await write(db)`) sees a rejected promise instead of
   * data quietly not being saved.
   */
  async function write(db, { removal = false } = {}) {
    // The one agreement check: every write of saved data comes through here.
    // `removal` is only for a delete, which adds nothing.
    const attempt = async (payload) => {
      if (!removal) {
        const before = consentChanges;
        if ((await getConsent()) !== 'agreed' || before !== consentChanges) throw notAgreed();
      }
      await chrome.storage.local.set({ [KEY]: payload });
      const err = globalThis.chrome && chrome.runtime && chrome.runtime.lastError;
      if (err) throw new Error(err.message || 'chrome.storage.local.set failed');
    };

    // backups[0] is the newest, so this gives up the oldest copy first, and
    // keeps going until the live data fits or no copies are left.
    let payload = db;
    for (;;) {
      try {
        await attempt(payload);
        db.backups = payload.backups; // keep the caller's db in sync with what landed
        return db;
      } catch (err) {
        if (err.name === 'CertBuddyNotAgreed') throw err;
        if (!Array.isArray(payload.backups) || !payload.backups.length) throw err;
        payload = { ...payload, backups: payload.backups.slice(0, -1) };
      }
    }
  }

  /**
   * A miss record.
   * @typedef {Object} Miss
   * @property {string} id
   * @property {number} ts          epoch ms
   * @property {string} host        where it was logged
   * @property {string} url
   * @property {string} exam        e.g. "SAP-C02"
   * @property {string} question    truncated question text
   * @property {string} yourAnswer
   * @property {string} correctAnswer
   * @property {string[]} topics    taxonomy ids
   * @property {string} reason      why-missed bucket id
   * @property {string} notes
   * @property {string} fact        specific memorizable fact/limit the question hinged on
   * @property {number[]} attempts  every time you missed THIS question
   * @property {string} fp          fingerprint used to match repeats
   * @property {string} disc        which stem discriminator the question turned on (taxonomy id)
   * @property {number[]} rights    timestamps of "got it right" events
   * @property {boolean} triaged    whether this capture has been classified (reason/fact picked,
   *                                 or reviewed later in the debrief)
   * @property {boolean} shaky      logged as "got it right" but only by guessing — counts like a
   *                                 miss for weak-area weighting
   * @property {?('knew'|'narrowed'|'guessed'|'memorized'|'intuition'|'didnt-know'|'slip')} confidence
   *                                 self-rated confidence, joined in from the matching Outcome by fp
   *                                 at capture time if not set explicitly. 'memorized' = high
   *                                 certainty, zero reasoning (pure answer-recognition on a reused
   *                                 question) — see focusTopics and isStubborn-style graduation logic
   *                                 for how this discounts a right. 'intuition' = correct-only,
   *                                 genuine recognition-primed competence — deliberately NOT given the
   *                                 same discount as 'memorized'; focusTopics/isStubborn key on the
   *                                 literal 'memorized' string only, so an 'intuition' right cools
   *                                 topics and graduates Stubborn questions same as any other right.
   *                                 'didnt-know' and 'slip' are wrong-only, both explicit reason
   *                                 classifications in themselves ("topic was entirely foreign" / "knew
   *                                 it, execution/attention slipped") — see
   *                                 outcomes.js's AUTO_REASON_BY_CONFIDENCE and Store.setReasonIfEmpty.
   * @property {?number} confNum    self-rated numeric confidence, 1-10, from the toast's stage-2
   *                                 scale — independent of the `confidence` bucket above and
   *                                 collected on either outcome dialect. Same first-tap-wins join
   *                                 rule as confidence (see Store.setConfNum / joinConfNumFromOutcome).
   * @property {?('pre'|'post')} confAt  which regime `confidence` was captured under, v0.20.0 — 'pre'
   *                                 (submit-gate toast) or 'post' (today's after-reveal toast); null
   *                                 for legacy/never-rated records. Joined alongside confidence only
   *                                 (see joinConfidenceFromOutcome), never independently.
   * @property {string[]} yourAnswers     every option you picked, as an array (multi-select aware) —
   *                                 the joined `yourAnswer` string stays for back-compat, this is the
   *                                 array it was built from (or a split-backfill of it for legacy records)
   * @property {string[]} correctAnswers  same idea for `correctAnswer`
   * @property {number} selectCount  how many options this question wanted picked — parsed from the stem
   *                                 ("select two"), else correctAnswers.length, else 1
   * @property {?{got:number,of:number}} partial  partial-credit result from Store.computePartial, or null
   *                                 when selectCount/correctAnswers.length <= 1 (nothing "partial" to show)
   * @property {?number} qnum        which numbered question this was on the exam/bank ("Question 7 of 75"),
   *                                 from Adapters.parseQuestionNumber at extraction time — metadata only,
   *                                 deliberately excluded from the fingerprint (see fingerprint()'s own
   *                                 comment and STEM_MARKER_RE in adapters.js): numbering is session-local
   *                                 on a randomized bank, so a repeat sighting can carry a different number
   *                                 than the first one did. addMiss's repeat-merge OVERWRITES this with the
   *                                 newest non-null reading rather than first-fill-wins — see its own comment.
   * @property {?number} qtotal      total question count from the same marker/heading, when stated; same
   *                                 overwrite-with-newest rule as qnum
   * @property {?number} seconds     per-question timer, v0.19.0 — integer seconds spent on the question
   *                                 before this outcome/miss was recorded (outcomes.js's firstSeen sighting
   *                                 map, clamped 0..3600), or null when the sighting was never captured
   *                                 (legacy records, or a manual tagger save with no passive sighting)
   * @property {?('quick'|'deep')} mode  which capture mode (v0.21.0) this record was made under — 'quick'
   *                                 (zero mandatory interaction, the default) or 'deep' (v0.20.0's
   *                                 pre-submit gate + full toasts); null for legacy records that predate
   *                                 the field. Sticky to the ORIGINAL capture on a repeat-merge (see
   *                                 addMiss), same rule as `shaky`.
   *
   * NOTE on 'memorized' as a single-value field: once a fp is flagged
   * memorized (via an Outcome or an explicit tagger save), that flag doesn't
   * expire on its own even if you later genuinely learn the question — v1
   * has no "un-memorize" signal. Accepted limitation; the reset path is a
   * fresh miss (a new attempt re-triggers normal handling) or a manual edit
   * of the record's confidence.
   */

  /**
   * A passive outcome record — one per question fingerprint, written by the
   * outcomes.js content module when it sees a "Correct answer." / "Incorrect
   * answer." banner. Independent of the miss log: an outcome can exist with
   * no matching miss (you got it right, or never opened the tagger).
   * @typedef {Object} Outcome
   * @property {string} id
   * @property {string} fp             fingerprint used to match repeats (same function as Miss.fp)
   * @property {string} questionSnippet  first 200 chars of the question text
   * @property {'correct'|'incorrect'} outcome
   * @property {?('knew'|'narrowed'|'guessed'|'memorized'|'intuition'|'didnt-know'|'slip')} confidence
   *                                 set once via the toast, first tap wins
   * @property {?number} confNum       self-rated numeric confidence, 1-10, from the toast's stage-2
   *                                 scale, set once, first tap wins — independent of `confidence`,
   *                                 collected on either outcome dialect
   * @property {?('pre'|'post')} confAt  same meaning as Miss.confAt, v0.20.0 — which regime `confidence`
   *                                 was captured under; null for legacy/never-rated records
   * @property {string} exam
   * @property {number} ts             epoch ms of the first detection
   * @property {number[]} attempts     every time this outcome was (re-)detected
   * @property {string} url
   * @property {string[]} yourAnswers     every option you picked, as an array (multi-select aware) —
   *                                 the joined `yourAnswer` string stays for back-compat, this is the
   *                                 array it was built from (or a split-backfill of it for legacy records)
   * @property {string[]} correctAnswers  same idea for `correctAnswer`
   * @property {number} selectCount  how many options this question wanted picked — parsed from the stem
   *                                 ("select two"), else correctAnswers.length, else 1
   * @property {?{got:number,of:number}} partial  partial-credit result from Store.computePartial, or null
   *                                 when selectCount/correctAnswers.length <= 1 (nothing "partial" to show)
   * @property {?number} qnum        same meaning and same overwrite-with-newest-non-null rule as Miss.qnum,
   *                                 applied by logOutcome's own re-detection branch instead of addMiss's
   * @property {?number} qtotal      same idea as Miss.qtotal
   * @property {?number} seconds     same meaning as Miss.seconds — set once at creation (logOutcome's
   *                                 re-detection branch never revises it; a re-detection is a re-read, not
   *                                 a new timing window)
   * @property {?('quick'|'deep')} mode  same meaning as Miss.mode, v0.21.0 — set once at creation
   *                                 (logOutcome's re-detection branch never revises it, same reasoning
   *                                 as `seconds`); null for legacy records
   */

  const Store = {
    KEY,
    CONSENT_KEY,
    NOTICE,
    newId,

    getConsent,

    /** Records "I agree" (true), or "Not now" and withdrawal (false). Not
     *  queued: turning saving off must not wait behind a pending save. */
    async setConsent(agreed) {
      consentChanges++;
      await chrome.storage.local.set({ [CONSENT_KEY]: { v: 1, agreed: agreed === true } });
      const err = chrome.runtime && chrome.runtime.lastError;
      if (err) throw new Error(err.message || 'could not record the choice');
    },

    /** Calls `fn` with the new state when it changes, here or elsewhere. */
    onConsentChange(fn) {
      if (!storageEvents || !storageEvents.addListener) return;
      storageEvents.addListener((changes, area) => {
        if (area === 'local' && changes[CONSENT_KEY]) getConsent().then(fn);
      });
    },

    async getAll() {
      return read();
    },

    async getMisses() {
      return (await read()).misses;
    },

    fingerprint,
    // Exposed alongside fingerprint so the pure-function test harness
    // (tests/test.html) can exercise the legacy-reason migration table
    // directly instead of round-tripping through storage. Not called
    // anywhere else in the extension outside normalizeMiss.
    migrateReason,
    // Same reasoning as migrateReason: lets tests/test.html exercise the
    // 'unsure' -> 'narrowed' confidence migration (see normalizeMiss /
    // normalizeOutcome above) directly, without a chrome.storage round trip.
    normalizeMiss,
    normalizeOutcome,
    // Exposed so tests/test.html can exercise setConfNum's clamping rule
    // directly — see clampConfNum's own doc comment.
    clampConfNum,
    // Exposed so tests/test.html can exercise the capture-mode fail-open
    // rule directly — see normalizeMode's own doc comment.
    normalizeMode,
    // Exposed so tests/test.html can exercise the partial-credit calculation
    // directly — see computePartial's own doc comment.
    computePartial,

    /** The existing record for this question, if you've missed it before. */
    async findRepeat(question) {
      const fp = fingerprint(question);
      if (!fp) return null;
      return (await read()).misses.find((m) => m.fp === fp) || null;
    },

    /**
     * The passive outcome record for a fingerprint, if one exists. Lets
     * callers (the tagger) check "was this already answered correctly?"
     * without reaching into raw db state themselves.
     */
    async getOutcomeByFp(fp) {
      if (!fp) return null;
      return (await read()).outcomes.find((o) => o.fp === fp) || null;
    },

    /**
     * The existing MISS record for a fingerprint, if one exists. Distinct
     * from findRepeat, which takes raw question text and computes the
     * fingerprint itself — this takes an fp directly. Used by the outcomes
     * toast to show a "seen before" honesty marker: a MISS already on file
     * for this fp means the question is a repeat, exactly where a "correct"
     * now is more likely recognition than reasoning.
     */
    async getMissByFp(fp) {
      if (!fp) return null;
      return (await read()).misses.find((m) => m.fp === fp) || null;
    },

    /**
     * Sets the "why" sentence from the outcome toast's stage 2 onto the MISS
     * record sharing this fp — the auto-capture on an incorrect outcome
     * always creates one first, so this is normally filling it in seconds
     * later. Only fills `notes` if it's currently empty; a non-empty notes
     * field (e.g. a manual tagger edit that landed first) gets the new text
     * APPENDED with ' · ' rather than overwritten, so neither source of notes
     * can silently clobber the other. No-op (returns null) if no miss with
     * this fp exists yet, or the text is empty.
     */
    async setNotesByFp(fp, text) {
      const trimmed = String(text || '').trim();
      if (!fp || !trimmed) return null;
      const db = await read();
      const m = db.misses.find((x) => x.fp === fp);
      if (!m) return null;
      m.notes = m.notes ? m.notes + ' · ' + trimmed : trimmed;
      await write(db);
      return m;
    },

    /**
     * Log a miss. If the same question is already on file, this records another
     * ATTEMPT on that record rather than creating a duplicate — repeat misses
     * are signal, but they shouldn't clutter the list or look like two
     * different questions on the same topic.
     */
    async addMiss(partial) {
      const db = await read();
      const now = Date.now();
      const fp = fingerprint(partial.question);

      const existing = fp ? db.misses.find((m) => m.fp === fp) : null;
      if (existing) {
        existing.attempts = [...(existing.attempts || [existing.ts]), now];
        existing.ts = now;
        // Later attempts overwrite earlier ones only where you filled something in.
        // `rights` is deliberately excluded — repeat-merge logs another MISS, so
        // it must never erase evidence you'd previously gotten this one right.
        for (const k of ['yourAnswer', 'correctAnswer', 'reason', 'notes', 'fact', 'exam', 'url', 'disc']) {
          if (partial[k]) existing[k] = partial[k];
        }
        if (partial.topics && partial.topics.length) existing.topics = partial.topics;
        // Arrays overwrite under the same only-when-non-empty rule as the
        // joined strings above (an attempt that didn't bring new answer data
        // shouldn't blank out what a previous attempt captured).
        if (partial.yourAnswers && partial.yourAnswers.length) existing.yourAnswers = partial.yourAnswers;
        if (partial.correctAnswers && partial.correctAnswers.length) existing.correctAnswers = partial.correctAnswers;
        if (partial.selectCount) existing.selectCount = partial.selectCount;
        existing.partial = computePartial(existing.yourAnswers, existing.correctAnswers, existing.selectCount);
        // qnum/qtotal: numbering is SESSION-LOCAL on a randomized question
        // bank — the same fp can carry a different number attempt-to-
        // attempt, so unlike every field above (only overwritten when the
        // new attempt actually brought something truthy), the latest
        // sighting always wins outright, keeping the record in sync with
        // where you most recently saw the question. Only a genuinely absent
        // (null/undefined) reading leaves the prior value alone — an
        // attempt whose extraction found no marker at all shouldn't blank
        // out a number a previous attempt did find.
        if (partial.qnum !== null && partial.qnum !== undefined) existing.qnum = partial.qnum;
        if (partial.qtotal !== null && partial.qtotal !== undefined) existing.qtotal = partial.qtotal;
        // `shaky` describes the ORIGINAL capture, not every subsequent
        // attempt — a shaky log matching an existing record just adds an
        // attempt and leaves shaky as-is. A later attempt that's NOT shaky
        // (a real miss) proves it's for real, so it clears the flag.
        if (partial.shaky === false) existing.shaky = false;
        // mode: which capture mode this record was made under, v0.21.0 —
        // sticky to the ORIGINAL capture, same idea as `shaky` above: a
        // later repeat attempt made under a different mode (the user
        // switched quick/deep mid-session) doesn't rewrite which mode this
        // question was FIRST captured under. Only fills if unset.
        if (existing.mode == null && (partial.mode === 'quick' || partial.mode === 'deep')) {
          existing.mode = partial.mode;
        }
        // This attempt counts as triaged if it explicitly says so, or if a
        // reason came with it — same rule as a fresh capture, applied to the
        // record as a whole (a triaged repeat re-flags it for the debrief).
        existing.triaged = partial.triaged !== undefined ? !!partial.triaged : !!(existing.triaged || partial.reason);
        // Confidence: first-fill-wins, same rule as setConfidence. An
        // explicit value on this attempt fills it; otherwise fall back to
        // whatever the passive-outcome toast already recorded for this fp.
        // Never overwrites a confidence this record already has.
        if (existing.confidence === null || existing.confidence === undefined) {
          if (partial.confidence !== null && partial.confidence !== undefined) {
            existing.confidence = partial.confidence;
            if (partial.confAt === 'pre' || partial.confAt === 'post') existing.confAt = partial.confAt;
          } else {
            joinConfidenceFromOutcome(existing, db);
          }
        }
        // confNum: same first-fill-wins rule, parallel to confidence above
        // (deliberately a separate branch, not folded in, so neither field's
        // fill can gate on the other's presence).
        if (existing.confNum === null || existing.confNum === undefined) {
          if (partial.confNum !== null && partial.confNum !== undefined) {
            existing.confNum = partial.confNum;
          } else {
            joinConfNumFromOutcome(existing, db);
          }
        }
        db.misses.sort((a, b) => b.ts - a.ts);
        await write(db);
        return { miss: existing, repeat: true, attempt: existing.attempts.length };
      }

      const miss = {
        id: newId(),
        ts: now,
        host: '',
        url: '',
        exam: '',
        question: '',
        yourAnswer: '',
        correctAnswer: '',
        yourAnswers: [],
        correctAnswers: [],
        selectCount: 1,
        topics: [],
        reason: '',
        notes: '',
        fact: '',
        disc: '',
        rights: [],
        triaged: false,
        shaky: false,
        confidence: null,
        confNum: null,
        confAt: null,
        qnum: null,
        qtotal: null,
        seconds: null,
        // Which capture mode this record was made under, v0.21.0; legacy
        // null. See the repeat-merge branch above for the sticky-to-
        // original-capture rule this same field follows on a repeat.
        mode: null,
        ...partial,
        fp,
        attempts: [now]
      };
      // A quick-capture is only "triaged" if a reason was actually picked at
      // save time — don't let a caller-omitted flag silently mark it done.
      if (partial.triaged === undefined) miss.triaged = !!miss.reason;
      if (!miss.selectCount) miss.selectCount = miss.correctAnswers.length || 1;
      // NOTE: this function's own `partial` PARAMETER (the caller's patch
      // object, e.g. `{ question, yourAnswer, ... }`) is an unrelated,
      // coincidental name collision with the NEW `miss.partial` FIELD below
      // ({got,of} | null) — same kind of coincidence as the 'didnt-know'
      // reason-id / confidence-value overlap noted near LEGACY_REASON_MAP
      // above. No actual conflict: one is a local binding, the other a
      // property on the record.
      miss.partial = computePartial(miss.yourAnswers, miss.correctAnswers, miss.selectCount);
      // Join confidence/confNum in from the passive-outcome log at capture
      // time, if this capture didn't already bring its own and one exists
      // for the fp.
      if (miss.confidence === null || miss.confidence === undefined) {
        joinConfidenceFromOutcome(miss, db);
      }
      if (miss.confNum === null || miss.confNum === undefined) {
        joinConfNumFromOutcome(miss, db);
      }
      db.misses.unshift(miss);
      await write(db);
      return { miss, repeat: false, attempt: 1 };
    },

    async updateMiss(id, patch) {
      const db = await read();
      const i = db.misses.findIndex((m) => m.id === id);
      if (i === -1) return null;
      const next = { ...db.misses[i], ...patch, id };
      if (patch.question !== undefined) next.fp = fingerprint(next.question);
      db.misses[i] = next;
      await write(db);
      return next;
    },

    /**
     * Record a "got it right" event on a miss — the flip side of a repeat
     * attempt. Doesn't touch `attempts`; rights and misses are counted
     * separately so focusTopics can net them against each other.
     */
    async markRight(id) {
      const db = await read();
      const m = db.misses.find((x) => x.id === id);
      if (!m) return null;
      m.rights = [...(m.rights || []), Date.now()];
      await write(db);
      return m;
    },

    /**
     * Removes a miss everywhere it is saved: the list, its answer-log entry
     * and the daily copies, so later exports don't carry it either.
     *
     * Same question on another record: that record keeps all its own data,
     * and the answer-log entry (one per question) stays until the last record
     * with that question is deleted.
     *
     * Works on what is stored, not read()'s tidied copy, so no other record
     * changes, and Undo can put back exactly what was there.
     */
    async deleteMiss(id) {
      const db = (await chrome.storage.local.get(KEY))[KEY];
      if (!db || !Array.isArray(db.misses)) return 0;
      const mine = (m) => isRecord(m) && m.id === id;
      const gone = db.misses.filter(mine);
      if (!gone.length) return 0;

      const backups = Array.isArray(db.backups) ? db.backups : [];
      const copies = backups.flatMap((b) => list(b && b.misses).filter(mine));
      const kept = db.misses.filter((m) => !mine(m));
      const stillAsked = new Set(kept.filter(isRecord).map(fpOf));
      const dropFps = new Set([...gone, ...copies].map(fpOf).filter((fp) => fp && !stillAsked.has(fp)));
      const logged = (o) => isRecord(o) && dropFps.has(o.fp);

      // What was taken, with its position, for Undo.
      const taken = { had: new Set(kept.filter(isRecord).map((m) => m.id)), backups: [] };
      const cut = (arr, test, into) =>
        list(arr).filter((x, i) => !(test(x) && into.push([i, x])));
      taken.misses = [];
      taken.outcomes = [];
      db.misses = cut(db.misses, mine, taken.misses);
      if (db.outcomes) db.outcomes = cut(db.outcomes, logged, taken.outcomes);
      for (const b of backups) {
        if (!isRecord(b)) continue;
        const from = { ts: b.ts, misses: [], outcomes: [] };
        if (b.misses) b.misses = cut(b.misses, mine, from.misses);
        if (b.outcomes) b.outcomes = cut(b.outcomes, logged, from.outcomes);
        if (from.misses.length || from.outcomes.length) taken.backups.push(from);
      }
      await write(db, { removal: true });
      deleted.set(id, taken);
      return gone.length;
    },

    /**
     * Undo for deleteMiss, on the page that deleted. Puts back what was taken
     * and overwrites nothing saved since: if the question was saved again, the
     * two become one record (newer values win; attempts, rights and notes are
     * kept from both) instead of a duplicate.
     */
    async restoreMiss(record) {
      const db = (await chrome.storage.local.get(KEY))[KEY] || emptyDb();
      const taken = deleted.get(record.id) ||
        { had: new Set(), misses: [[0, record]], outcomes: [], backups: [] };

      const now = list(db.misses).slice();
      db.misses = now.slice();
      const becameId = new Map(); // deleted id -> the record it was merged into
      for (const [i, m] of taken.misses) {
        const fp = fpOf(m);
        const twin = now.find((x) => isRecord(x) &&
          (x.id === m.id || (fp && fpOf(x) === fp && !taken.had.has(x.id))));
        if (!twin) { db.misses.splice(i, 0, m); continue; }
        becameId.set(m.id, twin.id);
        db.misses[db.misses.indexOf(twin)] = mergeBack(m, twin);
      }
      db.misses.sort((a, b) => ((b && b.ts) || 0) - ((a && a.ts) || 0));

      const outcomes = list(db.outcomes).slice();
      db.outcomes = outcomes.slice();
      for (const [i, o] of taken.outcomes) {
        const twin = outcomes.find((x) => isRecord(x) && x.fp === o.fp);
        if (!twin) db.outcomes.splice(i, 0, o);
        else db.outcomes[db.outcomes.indexOf(twin)] = mergeBack(o, twin);
      }

      for (const from of taken.backups) {
        const b = list(db.backups).find((x) => isRecord(x) && x.ts === from.ts);
        if (!b) continue; // that daily copy has since been replaced
        const ids = new Set(list(b.misses).map((m) => m && m.id));
        for (const [i, m] of from.misses) {
          const id = becameId.get(m.id) || m.id;
          if (!ids.has(id)) b.misses.splice(i, 0, id === m.id ? m : { ...m, id });
        }
        const fps = new Set(list(b.outcomes).map((o) => o && o.fp));
        for (const [i, o] of from.outcomes) if (!fps.has(o.fp)) b.outcomes.splice(i, 0, o);
      }

      await write(db);
      deleted.delete(record.id);
      return record;
    },

    /**
     * Log a passive outcome detection (the "Correct answer" / "Incorrect
     * answer" banner) for a question, keyed by fingerprint — independent of
     * the miss log. If this fp already has an outcome on file, this is a
     * RE-DETECTION (a re-render, or you revisiting the question later): it
     * adds an attempt but keeps the ORIGINAL outcome and confidence, since a
     * later view is a re-read, not a new attempt at the question.
     */
    async logOutcome({
      fp,
      questionSnippet,
      outcome,
      confidence = null,
      // v0.20.0: accepted directly so a pre-submit-gate rating (see
      // outcomes.js) can be written into a FRESH outcome record at
      // creation time, instead of only ever being filled in later via
      // setConfidence/setConfNum's first-tap-wins join.
      confNum = null,
      confAt = null,
      // Capture mode this outcome was logged under — 'quick' | 'deep' |
      // null, v0.21.0. Same real-whitelist reasoning as `seconds` below:
      // outcomes.js passes its module-level `mode` explicitly so it's
      // never silently dropped on the way into a NEW outcome record.
      mode = null,
      exam,
      url,
      yourAnswers = [],
      correctAnswers = [],
      selectCount,
      qnum = null,
      qtotal = null,
      // Per-question timer, v0.19.0 — computed by outcomes.js's
      // computeSecondsSince and destructured here explicitly (this is a real
      // whitelist, unlike addMiss's `...partial` spread) so it isn't
      // silently dropped on the way into a NEW outcome record below.
      seconds = null
    } = {}) {
      if (!fp) return { record: null, deduped: false }; // never log unattributable outcomes
      const db = await read();
      const now = Date.now();

      const existing = db.outcomes.find((o) => o.fp === fp);
      if (existing) {
        existing.attempts = [...(existing.attempts || [existing.ts]), now];
        // Same overwrite-with-newest-non-null rule as addMiss's repeat-merge
        // (see its own comment) — numbering is session-local on a
        // randomized bank, so a re-detection's fresher reading wins outright
        // instead of being gated behind first-tap-wins like confidence/confNum.
        if (qnum !== null && qnum !== undefined) existing.qnum = qnum;
        if (qtotal !== null && qtotal !== undefined) existing.qtotal = qtotal;
        await write(db);
        return { record: existing, deduped: true };
      }

      const resolvedSelectCount = selectCount || correctAnswers.length || 1;
      const record = {
        id: newId(),
        fp,
        questionSnippet: String(questionSnippet || '').slice(0, 200),
        outcome,
        confidence,
        confNum,
        confAt,
        mode,
        qnum,
        qtotal,
        seconds,
        exam: exam || '',
        ts: now,
        attempts: [now],
        url: url || '',
        yourAnswers,
        correctAnswers,
        selectCount: resolvedSelectCount,
        partial: computePartial(yourAnswers, correctAnswers, resolvedSelectCount)
      };
      db.outcomes.unshift(record);
      await write(db);
      return { record, deduped: false };
    },

    /**
     * First tap wins: sets confidence on the outcome record for this fp only
     * if it's currently null, and does the same for any miss record sharing
     * the fp (covers the case where the miss was logged before the toast was
     * answered). Never overwrites an existing confidence either side —
     * UNLESS `force: true` is passed, which overwrites a non-null value on
     * both sides too. `force` exists ONLY for the outcomes.js toast's own
     * "← back, re-pick" flow (a stage-1 mistap used to be permanent under
     * plain first-wins, which stopped being acceptable once there were 5
     * reshuffled buttons to fat-finger) — every other caller keeps calling
     * this with no third argument, so the default stays first-wins and
     * nothing about their behavior changes. `confAt` (v0.20.0, optional):
     * 'pre' | 'post', stamped onto whichever side(s) this call actually
     * writes confidence to — omitted by every caller except outcomes.js's
     * own post-toast confirm, which passes 'post'.
     */
    async setConfidence(fp, confidence, { force = false, confAt = null } = {}) {
      if (!fp) return { outcome: null, missesUpdated: 0 };
      const db = await read();

      const outcome = db.outcomes.find((o) => o.fp === fp) || null;
      if (outcome && (force || outcome.confidence === null || outcome.confidence === undefined)) {
        outcome.confidence = confidence;
        if (confAt === 'pre' || confAt === 'post') outcome.confAt = confAt;
      }

      let missesUpdated = 0;
      for (const m of db.misses) {
        if (m.fp === fp && (force || m.confidence === null || m.confidence === undefined)) {
          m.confidence = confidence;
          if (confAt === 'pre' || confAt === 'post') m.confAt = confAt;
          missesUpdated++;
        }
      }

      if (outcome || missesUpdated) await write(db);
      return { outcome, missesUpdated };
    },

    /**
     * Numeric-scale sibling of setConfidence, same first-tap-wins rule
     * (with the same `force` escape hatch, same restriction to the toast's
     * own re-pick flow) and same shape: sets confNum on the outcome record
     * for this fp only if it's currently null (or unconditionally if
     * `force`), and does the same for any miss record sharing the fp. `n`
     * is clamped/rounded into 1..10 via clampConfNum; a non-numeric `n`
     * clamps to null and this becomes a no-op (matches clampConfNum's own
     * contract — never stores garbage) regardless of `force`. Which outcome
     * dialect called it is the caller's business, not this function's — the
     * scale renders (and this gets called) on both.
     */
    async setConfNum(fp, n, { force = false } = {}) {
      if (!fp) return { outcome: null, missesUpdated: 0 };
      const clamped = clampConfNum(n);
      if (clamped === null) return { outcome: null, missesUpdated: 0 };
      const db = await read();

      const outcome = db.outcomes.find((o) => o.fp === fp) || null;
      if (outcome && (force || outcome.confNum === null || outcome.confNum === undefined)) {
        outcome.confNum = clamped;
      }

      let missesUpdated = 0;
      for (const m of db.misses) {
        if (m.fp === fp && (force || m.confNum === null || m.confNum === undefined)) {
          m.confNum = clamped;
          missesUpdated++;
        }
      }

      if (outcome || missesUpdated) await write(db);
      return { outcome, missesUpdated };
    },

    /**
     * Generic version of what used to be a didnt-know-only setter: certain
     * wrong-dialect confidence picks ARE a reason classification in
     * themselves ("didn't know" -> never-learned, "slip"/silly-mistake ->
     * misread — see AUTO_REASON_BY_CONFIDENCE in outcomes.js) — this fills
     * `reason` onto the auto-captured miss record for `fp` the instant the
     * toast records such a pick (see chooseConfidence), instead of leaving
     * it for a separate debrief triage pass. Only fills `reason` if it's
     * currently empty — a reason already chosen (by a prior capture, or a
     * manual tagger edit that landed first) is never overwritten. No-op if
     * no miss with this fp exists yet (same limitation as setNotesByFp —
     * nothing here depends on the auto-capture having already run, it just
     * normally has by the time a user reaches this).
     *
     * Returning the miss on success (null on no-op) is load-bearing: the
     * toast uses truthiness of the return value — not a later re-read of
     * `reason` — to know whether ITS OWN pick is what just got applied, so
     * it knows whether a later change-of-mind should call clearAutoReason /
     * replaceAutoReason. See those functions' own doc comments.
     */
    async setReasonIfEmpty(fp, reason) {
      if (!fp || !reason) return null;
      const db = await read();
      const m = db.misses.find((x) => x.fp === fp);
      if (!m || m.reason) return null;
      m.reason = reason;
      m.triaged = true;
      await write(db);
      return m;
    },

    /**
     * Reverts setReasonIfEmpty's auto-classification: resets `reason` to ''
     * and `triaged` to false on the miss record for `fp`. Call this ONLY
     * when the caller already knows — via its own state (outcomes.js's
     * toastAutoReason flag), not by comparing the current value of
     * `reason` — that ITS earlier setReasonIfEmpty call is what set the
     * reason. A value comparison can't tell "the toast set this" apart from
     * "a pre-existing or panel-set reason just happens to already read
     * 'never-learned'/'misread'" — which is exactly why this function
     * performs the revert unconditionally (short of the record existing at
     * all) instead of re-deriving its own guard from `reason`. No-op if no
     * miss with this fp exists.
     */
    async clearAutoReason(fp) {
      if (!fp) return null;
      const db = await read();
      const m = db.misses.find((x) => x.fp === fp);
      if (!m) return null;
      m.reason = '';
      m.triaged = false;
      await write(db);
      return m;
    },

    /**
     * Switches the miss record for `fp` from one of THIS toast's own
     * auto-reasons to another (e.g. "silly mistake" -> back -> "didn't
     * know") — a single read-write that overwrites `reason` unconditionally,
     * unlike setReasonIfEmpty's only-if-empty guard, which would otherwise
     * refuse to write over the FIRST auto-reason this same toast already
     * applied. Only ever called while the toast's own toastAutoReason flag
     * says a reason it wrote is what's currently standing — same
     * flag-is-the-guard rule as clearAutoReason, so a panel-set or
     * pre-existing reason is never reached by this path (chooseConfidence
     * only calls it when toastAutoReason is already non-null). No-op if no
     * miss with this fp exists.
     */
    async replaceAutoReason(fp, reason) {
      if (!fp || !reason) return null;
      const db = await read();
      const m = db.misses.find((x) => x.fp === fp);
      if (!m) return null;
      m.reason = reason;
      m.triaged = true;
      await write(db);
      return m;
    },

    /**
     * Snapshot `misses` (and, from v2, `outcomes`) into `backups` if the
     * newest one is more than a day old (or there isn't one yet). This is
     * corruption insurance, not a real backup — it lives in the same storage
     * blob it's protecting, so it's useless against a profile wipe or the
     * extension being removed. Export JSON (Data tab) is the only copy that
     * survives those.
     */
    async snapshotIfDue() {
      if ((await getConsent()) !== 'agreed') return false;
      const db = await read();
      const newest = db.backups[0];
      if (newest && Date.now() - newest.ts < 86400000) return false;

      // chrome.storage.local's cap is ~10MB (QUOTA_BYTES). `backups` holds up
      // to 3 full copies of misses+outcomes, so it's what pushes a blob
      // toward that ceiling fastest. QUOTA_WARN_BYTES is ~70% of the quota —
      // crossing it prunes down to just the newest backup *before* adding
      // another, so normal growth never has to fall back on write()'s
      // drop-oldest-and-retry recovery in the first place.
      const QUOTA_WARN_BYTES = 7_000_000; // ~70% of chrome.storage.local's ~10MB cap
      const size = JSON.stringify(db).length;
      if (size > QUOTA_WARN_BYTES) {
        console.warn(`[Cert Buddy] storage blob is ${size} bytes (over the ${QUOTA_WARN_BYTES}-byte warn threshold) — pruning backups to 1`);
        db.backups = db.backups.slice(0, 1);
      }

      // structuredClone-ish: no shared refs with live data
      const misses = JSON.parse(JSON.stringify(db.misses));
      const outcomes = JSON.parse(JSON.stringify(db.outcomes));
      db.backups = [{ ts: Date.now(), misses, outcomes }, ...db.backups].slice(0, 3);
      await write(db);
      return true;
    },

    async getSettings() {
      return (await read()).settings;
    },

    async setSettings(patch) {
      const db = await read();
      db.settings = { ...db.settings, ...patch };
      await write(db);
      return db.settings;
    },

    async setBadgeHidden(host, hidden) {
      const db = await read();
      const hosts = new Set(db.settings.hiddenHosts || []);
      if (hidden) hosts.add(host);
      else hosts.delete(host);
      db.settings.hiddenHosts = [...hosts];
      await write(db);
    },

    /**
     * Capture mode, v0.21.0 — 'quick' (default) or 'deep'. Thin
     * normalize-on-the-way-out wrapper over settings.mode, same shape as
     * every other settings getter/setter here (see normalizeMode's own
     * doc comment for the fail-open reasoning).
     */
    async getMode() {
      return normalizeMode((await read()).settings.mode);
    },

    async setMode(mode) {
      return Store.setSettings({ mode: normalizeMode(mode) });
    },

    /**
     * Incorrect outcomes with a numeric rating of at least `minRating`,
     * newest first. `unrated` counts the incorrect outcomes without a rating
     * from 1 to 10: they can't be placed on either side of the threshold.
     */
    confidentMistakes(outcomes, minRating) {
      const wrong = (Array.isArray(outcomes) ? outcomes : []).filter((o) => o && o.outcome === 'incorrect');
      const rated = wrong.filter((o) => Number.isInteger(o.confNum) && o.confNum >= 1 && o.confNum <= 10);
      return {
        items: rated.filter((o) => o.confNum >= minRating).sort((a, b) => (b.ts || 0) - (a.ts || 0)),
        rated: rated.length,
        unrated: wrong.length - rated.length
      };
    },

    isUntagged(m) {
      return !!m && !(Array.isArray(m.topics) &&
        m.topics.some(t => typeof t === 'string' && t.trim()));
    },

    /**
     * Topics ranked by how much they've cost you. Weighted by attempts, so a
     * question you've now missed three times outranks three one-off misses.
     * Pure — pass in the misses you already have.
     */
    weakAreas(misses) {
      const counts = new Map();
      for (const m of misses) {
        const weight = (m.attempts || [m.ts]).length;
        for (const t of Array.isArray(m.topics) ? m.topics : []) {
          if (typeof t !== 'string' || !t.trim()) continue;
          const prev = counts.get(t) || { weight: 0, questions: 0 };
          counts.set(t, { weight: prev.weight + weight, questions: prev.questions + 1 });
        }
      }
      return [...counts.entries()]
        .map(([topic, v]) => ({ topic, ...v }))
        .sort((a, b) => b.weight - a.weight || a.topic.localeCompare(b.topic));
    },

    /**
     * Median answer time and sample size per topic, slowest topic first.
     * A median keeps one forgotten tab from dominating a topic. Each saved
     * record is one sample (repeats keep a single `seconds`) and counts once
     * toward each of its topics. 0 is a real reading; a missing, non-numeric
     * or negative one is left out and counted in `missing`.
     *
     * `outcomes` (optional): records saved from the capture panel or the
     * correct-answer toast carry no `seconds`, so the time logged on the
     * outcome with the same fp stands in. Outcomes with no saved record are
     * ignored, because only saved records have topics. Pure.
     * @returns {{topics:{topic:string,median:number,samples:number}[], timed:number, missing:number, untagged:number}}
     */
    timeByTopic(misses, outcomes = []) {
      const isTime = (s) => Number.isFinite(s) && s >= 0;
      const logged = new Map();
      for (const o of Array.isArray(outcomes) ? outcomes : []) {
        if (o && o.fp && isTime(o.seconds) && !logged.has(o.fp)) logged.set(o.fp, o.seconds);
      }

      const groups = new Map(); // topic -> seconds[]
      let timed = 0, missing = 0, untagged = 0;
      for (const m of Array.isArray(misses) ? misses : []) {
        if (!m) continue;
        if (Store.isUntagged(m)) { untagged++; continue; }
        const seconds = isTime(m.seconds) ? m.seconds : m.fp ? logged.get(m.fp) : undefined;
        if (seconds === undefined) { missing++; continue; }
        timed++;
        for (const t of new Set(m.topics)) {
          if (typeof t !== 'string' || !t.trim()) continue;
          if (!groups.has(t)) groups.set(t, []);
          groups.get(t).push(seconds);
        }
      }

      const topics = [...groups.entries()].map(([topic, times]) => {
        times.sort((a, b) => a - b);
        const mid = times.length >> 1;
        const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
        return { topic, median, samples: times.length };
      }).sort((a, b) => b.median - a.median || b.samples - a.samples || a.topic.localeCompare(b.topic));
      return { topics, timed, missing, untagged };
    },

    /**
     * Topics ranked by recency-weighted attempts, 14-day half-life — a topic
     * you just missed outranks one you used to miss a lot but haven't lately.
     * A "got it right" event decays the same way and is subtracted, so a
     * topic you've since nailed a few times fades out even if you missed it
     * hard a week ago. Net contribution per question is floored at 0 — a
     * question can cancel its own weight out, but it can't push a topic's
     * total negative. Pure — pass in the misses (and `now`, for testability)
     * you already have.
     *
     * `outcomes` (optional, default []) is the passive outcome log — used
     * only to find fps flagged confidence:'memorized'. A memorized right is
     * pure answer-recognition, not evidence you've learned the material, so
     * it must not fake progress the way a genuine right does: for those fps
     * the rights-decay subtraction is skipped entirely (miss attempts still
     * count in full, same as if no right had ever happened). Omitted/empty
     * `outcomes` reproduces the pre-existing behavior exactly — purely
     * additive.
     */
    focusTopics(misses, now = Date.now(), outcomes = []) {
      const HALF_LIFE_DAYS = 14;
      const decay = (ts) => Math.pow(0.5, (now - ts) / 86400000 / HALF_LIFE_DAYS);
      const memorizedFps = new Set(
        (outcomes || [])
          .filter((o) => o && o.fp && o.confidence === 'memorized')
          .map((o) => o.fp)
      );
      const counts = new Map();
      for (const m of misses) {
        const missWeight = (m.attempts || [m.ts]).reduce((sum, ts) => sum + decay(ts), 0);
        const rightWeight = memorizedFps.has(m.fp)
          ? 0
          : (m.rights || []).reduce((sum, ts) => sum + decay(ts), 0);
        const contribution = Math.max(0, missWeight - rightWeight);
        for (const t of m.topics || []) {
          const prev = counts.get(t) || { weight: 0, questions: new Set() };
          prev.weight += contribution;
          prev.questions.add(m.id);
          counts.set(t, prev);
        }
      }
      return [...counts.entries()]
        .map(([topic, v]) => ({ topic, weight: v.weight, questions: v.questions.size }))
        .sort((a, b) => b.weight - a.weight || a.topic.localeCompare(b.topic));
    },

    /**
     * Why a topic is where it is in weakAreas(), for "Why here?". Every number
     * comes from the two rankings themselves, so this can't disagree with them.
     * weakAreas counts every miss and ignores rights, so a retake only shows in
     * focusTopics: `focusBefore` is the topic's weight there without any right,
     * `focusNow` with them. `uncounted` is how many retaken questions make no
     * difference there (a memorized right). Pure.
     * @returns {?{rank:number, of:number, misses:number, questions:number, repeats:number[],
     *   guessed:number, tied:string[], retaken:number, uncounted:number, focusBefore:number,
     *   focusNow:number}} null when the topic has no misses.
     */
    explainWeakArea(topic, misses, now = Date.now(), outcomes = []) {
      const ranked = Store.weakAreas(misses);
      const index = ranked.findIndex((r) => r.topic === topic);
      if (index < 0) return null;
      const { weight, questions } = ranked[index];
      const focusOf = (rows) => Store.focusTopics(rows, now, outcomes).find((r) => r.topic === topic)?.weight || 0;
      const withoutRights = (m) => ({ ...m, rights: [] });
      const mine = misses.filter((m) => Array.isArray(m.topics) && m.topics.includes(topic));
      const retaken = mine.filter((m) => m.rights?.length);
      return {
        rank: index + 1,
        of: ranked.length,
        misses: weight,
        questions,
        repeats: mine.map((m) => (m.attempts || [m.ts]).length).filter((n) => n > 1).sort((a, b) => b - a),
        guessed: mine.filter((m) => m.shaky).length,
        tied: ranked.filter((r) => r.weight === weight && r.topic !== topic).map((r) => r.topic),
        retaken: retaken.length,
        uncounted: retaken.filter((m) => focusOf([m]) === focusOf([withoutRights(m)])).length,
        focusBefore: focusOf(mine.map(withoutRights)),
        focusNow: focusOf(mine)
      };
    },

    /**
     * Groups misses into study sessions by each miss's LATEST attempt
     * timestamp: sort those descending, and a gap of more than 90 minutes
     * between consecutive latest-attempts starts a new session. This is what
     * powers the debrief — "what did I just study" rather than "what have I
     * ever missed". Pure — pass in the misses you already have.
     * @returns {{start:number,end:number,misses:object[]}[]} newest session first.
     */
    sessionize(misses) {
      const GAP_MS = 90 * 60 * 1000;
      const items = misses
        .map((m) => ({ m, latest: Math.max(...(m.attempts && m.attempts.length ? m.attempts : [m.ts])) }))
        .sort((a, b) => b.latest - a.latest);

      const sessions = [];
      for (const { m, latest } of items) {
        const cur = sessions[sessions.length - 1];
        if (cur && cur.end - latest <= GAP_MS) {
          cur.misses.push(m);
          cur.start = latest; // items arrive newest-first, so this only ever shrinks
        } else {
          sessions.push({ start: latest, end: latest, misses: [m] });
        }
      }
      return sessions;
    },

    /**
     * A non-restorable, topic-only CSV. Pass the shipped taxonomy's TOPICS
     * list, never topic labels from imported records. Unknown or missing tags
     * share one bucket; a question contributes at most once to each topic.
     * Pure: unlike exportJson(), this never writes an export timestamp.
     */
    topicSummaryCsv(misses, topics) {
      const labels = new Map(topics.map(({ id, label }) => [id, label]));
      const unknown = 'Unknown / untagged';
      const rows = misses.map((m) => {
        const tags = (Array.isArray(m.topics) ? m.topics : [])
          .filter((t) => typeof t === 'string' && t.trim());
        const names = tags.map((t) => labels.get(t) || unknown);
        return {
          topics: [...new Set(names.length ? names : [unknown])],
          attempts: Array.isArray(m.attempts) && m.attempts.length ? m.attempts : [m.ts]
        };
      });
      // Quote text cells (doubling embedded quotes) and neutralize formula
      // prefixes, including after whitespace. The count cells are numbers
      // derived from array lengths, never strings taken from the records.
      const cell = (text) => {
        const safe = /^[\s\x00-\x1f]*[=+\-@＝＋－＠]|^[\t\r\n]/.test(text) ? "'" + text : text;
        return '"' + safe.replace(/"/g, '""') + '"';
      };
      return [
        'Topic,Unique missed questions,Missed attempts',
        ...Store.weakAreas(rows).map(({ topic, questions, weight }) =>
          [cell(topic), questions, weight].join(','))
      ].join('\r\n') + '\r\n';
    },

    async exportJson() {
      const db = await read();
      const json = JSON.stringify({ ...db, exportedAt: new Date().toISOString() }, null, 2);
      db.settings.lastExportAt = Date.now();
      // A full or failing store is exactly when the export matters most, so
      // not being able to record the export time must not stop it.
      await write(db).catch((e) => {
        if (e.name !== 'CertBuddyNotAgreed') console.warn('[Cert Buddy] could not record export time', e);
      });
      return json;
    },

    /**
     * What importJson would do with this backup right now, as counts only.
     * Runs the same merge on a fresh copy and never writes it.
     */
    async previewImport(text) {
      const incoming = parseBackup(text);
      return mergeBackup(await read(), incoming);
    },

    /**
     * Merge imported misses by ID or fingerprint.
     * Preserve history and notes without duplicating records.
     * Older exports without outcomes are still supported.
     */
    async importJson(text) {
      const incoming = parseBackup(text);
      const db = await read();
      const counts = mergeBackup(db, incoming);
      await write(db);
      return counts;
    },
    /** Everything the extension has stored, the agreement included. */
    async clearAll() {
      await chrome.storage.local.clear();
      deleted.clear();
    }
  };

  // Every write above reads the whole blob, changes it and writes it back, so
  // two running at once would drop one change. Run them one at a time: the
  // queue orders this page's saves, and a turn from background.js orders them
  // against other tabs and the popup.
  /** Waits for this page's turn; resolves to a function that ends it. */
  function takeTurn() {
    const unordered = () => {}; // no worker to ask: saving beats not saving
    return new Promise((resolve) => {
      try {
        const port = chrome.runtime.connect({ name: 'certbuddy.lock' });
        port.onMessage.addListener(() => resolve(() => port.disconnect()));
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          resolve(unordered);
        });
      } catch (e) {
        resolve(unordered);
      }
    });
  }

  let queue = Promise.resolve();
  for (const name of [
    'addMiss', 'updateMiss', 'markRight', 'deleteMiss', 'restoreMiss', 'logOutcome',
    'setNotesByFp', 'setConfidence', 'setConfNum', 'setReasonIfEmpty', 'clearAutoReason',
    'replaceAutoReason', 'snapshotIfDue', 'setSettings', 'setBadgeHidden', 'exportJson', 'importJson', 'clearAll'
  ]) {
    const fn = Store[name];
    Store[name] = (...args) => {
      const run = queue.then(async () => {
        const done = await takeTurn();
        try {
          return await fn(...args);
        } finally {
          done();
        }
      });
      queue = run.catch(() => {}); // a failed save must not block the next one
      return run;
    };
  }

  root.CertBuddyStore = Store;
})(globalThis);
