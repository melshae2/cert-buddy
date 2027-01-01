/**
 * Cert Buddy dashboard. Runs both as the toolbar popup and, via ?view=full,
 * as a normal tab.
 */
(function () {
  const Store = globalThis.CertBuddyStore;
  const Tax = globalThis.CertBuddyTaxonomy;
  const $ = (id) => document.getElementById(id);

  const isFull = new URLSearchParams(location.search).get('view') === 'full';
  if (isFull) {
    document.body.classList.add('expanded');
    $('expand').hidden = true;
  }

  let misses = [];
  let outcomes = [];
  // fps whose outcome record is confidence:'memorized' — a pure
  // answer-recognition right that must not fake progress. Recomputed once
  // per load() and reused by every render function that needs the honesty
  // rules (focusTopics decay skip, stubborn graduation block) instead of
  // each one re-deriving it from `outcomes`.
  let memorizedFps = new Set();
  const UNTAGGED = Symbol('untagged');
  // Recent shows one topic or one reason at a time. Set both in filterRecent().
  let topicFilter = null;
  let reasonFilter = null;
  const RECENT_BATCH = 200;
  let recentLimit = RECENT_BATCH;

  // Undo-delete: the most recently deleted record, kept only in memory. If
  // the popup closes before Undo is clicked, this is simply lost and the
  // delete (already written to storage) stands.
  let undoRecord = null;
  let undoTimer = null;

  let activeTabId = null; // set by checkActiveTab(), used by the inject button

  let consent = 'unasked';
  let readingNotice = false; // "Read the notice" after "Not now"

  $('consentTitle').textContent = Store.NOTICE.title;
  $('consentBody').innerHTML = Store.NOTICE.body.map((p) => `<p>${p}</p>`).join('');

  function renderConsent() {
    const agreed = consent === 'agreed';
    $('consent').hidden = !(consent === 'unasked' || (!agreed && readingNotice));
    $('savingRow').hidden = !$('consent').hidden;
    $('savingText').textContent = agreed ? 'Saving is on.' : 'Saving is off. Nothing new is saved.';
    $('savingBtn').textContent = agreed ? 'Turn off saving' : 'Read the notice';
    for (const b of document.querySelectorAll('.mode-toggle button')) b.disabled = !agreed;
    if (!agreed) $('notUdemyBar').hidden = true;
  }

  const fmtDate = (ts) => {
    const d = new Date(ts);
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString();
  };
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );

  /**
   * URL scheme allowlist for anything rendered as an href. `m.url` is
   * page-supplied (captured from `location.href` at tag time, or imported
   * from someone else's export JSON) — HTML-escaping it is not enough on its
   * own, since `javascript:`/`data:` survive escaping unchanged and still
   * execute on click. Only http:/https: parse through; everything else,
   * including anything `new URL` can't parse at all, returns '' so the
   * caller omits the anchor entirely instead of rendering a dead/dangerous
   * href="".
   */
  const safeUrl = (u) => {
    try {
      const parsed = new URL(String(u || ''));
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? u : '';
    } catch (e) {
      return '';
    }
  };

  const truncate = (s, n) => {
    s = String(s || '');
    return s.length > n ? s.slice(0, n).trimEnd() + '…' : s;
  };

  /** "#7" or "#7/75" (when qtotal's known) — '' when qnum wasn't captured. */
  const qnumPillHtml = (m) =>
    m.qnum === null || m.qnum === undefined
      ? ''
      : `<span class="qnum-pill">#${esc(m.qnum)}${m.qtotal ? `/${esc(m.qtotal)}` : ''}</span>`;

  /** Shared auto-grow sizing for textareas that replace what used to be
   *  single-line inputs. Call on 'input' and once after setting .value
   *  programmatically. */
  function autogrow(el) {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  async function load() {
    consent = await Store.getConsent();
    renderConsent();
    const db = await Store.getAll();
    misses = db.misses;
    outcomes = db.outcomes || [];
    memorizedFps = new Set(
      outcomes.filter((o) => o && o.fp && o.confidence === 'memorized').map((o) => o.fp)
    );

    // First-run empty state: nothing to rank or search yet, so swap the
    // whole dashboard for a short "how to log your first miss" hero.
    // Keep the Data tab available for saved records, backups, or hidden badges.
    const empty = !misses.length && !outcomes.length &&
      !db.backups.some((b) => (b.misses || []).length || (b.outcomes || []).length);
    const hiddenHosts = db.settings.hiddenHosts || [];
    $('hero').hidden = !empty || consent !== 'agreed';
    $('stats').hidden = empty;
    $('tabsNav').hidden = empty && hiddenHosts.length === 0;
    $('mainPanes').hidden = $('tabsNav').hidden;
    if (empty) {
      $('focusCard').hidden = true;
      $('debriefCard').hidden = true;
      if (hiddenHosts.length) switchTab('data');
    }

    renderStats();
    renderDebriefCard();
    renderFocusCard();
    renderWeak();
    renderReasons();
    renderDiscList();
    renderTimeByTopic();
    renderRecent(recentLimit);
    renderInsights();
    renderHiddenBadges(hiddenHosts);

    // Include any new snapshot in the count without delaying the dashboard.
    await Store.snapshotIfDue();
    if (!$('tab-data').hidden) showStorageUsage();
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${Number((bytes / 1024).toFixed(1))} KiB`;
    return `${Number((bytes / 1024 ** 2).toFixed(2))} MiB`;
  }

  const shortcutHelp = $('shortcutHelp'), shortcutGuide = $('shortcutGuide');
  const storageHelp = $('storageHelp'), storageHint = $('storageHint');
  // Native modal behavior keeps the dashboard inert and handles Escape; no
  // shortcut listeners are added to the popup or the practice page.
  shortcutHelp.addEventListener('click', () => {
    if (shortcutGuide.open) return;
    storageHint.hidden = true;
    shortcutGuide.showModal();
  });
  $('shortcutClose').addEventListener('click', () => shortcutGuide.close());
  shortcutGuide.addEventListener('close', () => shortcutHelp.focus());
  const showHint = () => { storageHint.hidden = false; };
  storageHelp.addEventListener('mouseenter', showHint);
  storageHelp.addEventListener('focus', showHint);
  storageHelp.addEventListener('click', showHint);
  // The pointer can move from the button onto the hint while reading it.
  storageHelp.parentElement.addEventListener('mouseleave', () => {
    if (document.activeElement !== storageHelp) storageHint.hidden = true;
  });
  storageHelp.addEventListener('blur', () => {
    if (!storageHelp.parentElement.matches(':hover')) storageHint.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !shortcutGuide.open && !storageHint.hidden) {
      e.preventDefault();
      storageHint.hidden = true;
    }
  });

  let usageRequest = 0;
  async function showStorageUsage() {
    const request = ++usageRequest;
    const status = $('storageUsage');
    status.textContent = 'Checking local storage…';
    let message = 'Local storage usage unavailable.';
    try {
      const local = chrome.storage.local;
      const used = await local.getBytesInUse?.(null);
      if (Number.isSafeInteger(used) && used >= 0) {
        const limit = local.QUOTA_BYTES;
        const amount = formatBytes(used);
        message = `Local storage · ${amount} used`;
        if (Number.isSafeInteger(limit) && limit > 0) {
          const percent = Math.floor(100 * used / limit);
          const label = used > 0 && percent === 0 ? '<1' : percent;
          const capacity = formatBytes(limit);
          // Avoid showing "10 MiB of 10 MiB" just before the quota is reached.
          const prefix = used < limit && amount === capacity ? '<' : '';
          message = `Local storage · ${prefix}${amount} of ${capacity} used (${label}%)`;
          if (percent >= 100) message += '. Storage is full.';
          else if (percent >= 90) message += '. Storage is nearly full.';
        }
      }
    } catch {
      // A failed measurement must never interrupt backup or import.
    }
    // Switching tabs or importing can start a newer measurement.
    if (request === usageRequest) status.textContent = message;
  }

  function renderHiddenBadges(hosts) {
    $('hiddenBadges').hidden = hosts.length === 0;
    $('hiddenBadgeHosts').replaceChildren(...hosts.map((host) => {
      const row = document.createElement('li');
      const show = document.createElement('button');
      show.className = 'btn';
      show.type = 'button';
      show.textContent = 'Show badge';
      show.setAttribute('aria-label', `Show badge on ${host}`);
      show.addEventListener('click', async () => {
        show.disabled = true;
        try {
          await Store.setBadgeHidden(host, false);
          $('dataMsg').textContent = `Badge restored on ${host}. Reload that page to see it.`;
          await load();
        } catch (err) {
          $('dataMsg').textContent = `Could not restore the badge: ${err.message}`;
        } finally {
          show.disabled = false;
        }
      });
      row.append(host, ' ', show);
      return row;
    }));
  }

  /** Shared by the manual Export button and the auto-backup below. */
  async function exportNow() {
    const json = await Store.exportJson();
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `cert-buddy-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return json;
  }

  /** Undo toast for card delete. ~8s to click Undo before the delete stands for good. */
  function showUndoToast(record) {
    undoRecord = record;
    clearTimeout(undoTimer);
    $('toastMsg').textContent = 'Miss deleted —';
    $('toastUndo').hidden = false;
    $('toast').hidden = false;
    undoTimer = setTimeout(() => {
      $('toast').hidden = true;
      undoRecord = null;
    }, 8000);
  }

  /** A message in the same bar as Undo, without the button. */
  function showMessage(text) {
    clearTimeout(undoTimer);
    undoRecord = null;
    $('toastMsg').textContent = text;
    $('toastUndo').hidden = true;
    $('toast').hidden = false;
    undoTimer = setTimeout(() => ($('toast').hidden = true), 8000);
  }

  const attemptsOf = (m) => m.attempts || [m.ts];
  const rightsOf = (m) => m.rights || [];

  /** Missed 3+ times with no right since the last miss — change how you
   *  study these, not how often. Graduates the moment a right postdates
   *  the latest attempt — UNLESS the fp is flagged memorized, in which case
   *  no right graduates it: a memorized "right" is answer-recognition, not
   *  proof the question is fixed, so it stays stubborn until a real miss or
   *  a manual edit resets it (see the confidence typedef note in store.js). */
  function isStubborn(m, memorized = memorizedFps) {
    const attempts = attemptsOf(m);
    if (attempts.length < 3) return false;
    if (memorized.has(m.fp)) return true;
    const latestAttempt = Math.max(...attempts);
    const rights = rightsOf(m);
    const latestRight = rights.length ? Math.max(...rights) : 0;
    return latestAttempt > latestRight;
  }

  /**
   * If a discriminator has racked up 3+ misses in the last 14 days, that's
   * worth a callout at the top of the focus card. Picks the worst offender
   * when more than one qualifies.
   */
  function discCallout() {
    const WINDOW_MS = 14 * 86400000;
    const now = Date.now();
    const counts = new Map();
    for (const m of misses) {
      if (!m.disc) continue;
      const latest = Math.max(...attemptsOf(m));
      if (now - latest > WINDOW_MS) continue;
      counts.set(m.disc, (counts.get(m.disc) || 0) + 1);
    }
    let best = null;
    for (const [disc, n] of counts) {
      if (n >= 3 && (!best || n > best.n)) best = { disc, n };
    }
    return best;
  }

  function renderStats() {
    const weekAgo = Date.now() - 7 * 86400000;
    const topics = new Set(misses.flatMap((m) => m.topics || []));
    const totalAttempts = misses.reduce((n, m) => n + attemptsOf(m).length, 0);
    const repeats = misses.filter((m) => attemptsOf(m).length > 1).length;

    $('statTotal').textContent = misses.length;
    $('stat7').textContent = misses.reduce(
      (n, m) => n + attemptsOf(m).filter((t) => t >= weekAgo).length,
      0
    );
    $('statTopics').textContent = topics.size;

    const exams = [...new Set(misses.map((m) => m.exam).filter(Boolean))];
    $('subline').textContent = !misses.length && consent !== 'agreed'
      ? 'Nothing saved.'
      : misses.length
      ? `${exams.join(', ') || 'Untagged exam'} · ${totalAttempts} miss${totalAttempts === 1 ? '' : 'es'}` +
        (repeats ? ` · ${repeats} repeat${repeats > 1 ? 's' : ''}` : '') +
        ` · latest ${fmtDate(misses[0].ts)}`
      : 'No misses logged yet — hit Alt+M on a practice question.';

    renderExportNudge(totalAttempts);
  }

  /**
   * Local storage dies with the browser profile. Nag proportionally — but
   * never download anything on our own: an unrequested Save dialog reads as
   * the extension acting on you. One click, your click.
   */
  async function renderExportNudge(totalAttempts) {
    const el = $('nudge');
    const s = await Store.getSettings();
    const days = s.lastExportAt ? Math.floor((Date.now() - s.lastExportAt) / 86400000) : null;
    const stale = days === null ? misses.length >= 10 : days >= 14 && misses.length > 0;
    if (!stale) {
      el.hidden = true;
      return;
    }
    const msg =
      days === null
        ? `${totalAttempts} misses logged and never exported.`
        : `Last export was ${days} days ago.`;
    el.innerHTML = `${esc(msg)} <button class="link" id="nudgeExport">Export now</button>`;
    el.querySelector('#nudgeExport').addEventListener('click', async () => {
      await exportNow();
      await load();
    });
    el.hidden = false;
  }

  const WEAK_VISIBLE = 6;
  // Topics whose "Why here?" is open. Kept across redraws, so marking a question
  // "got it right" updates the explanation instead of closing it.
  const whyOpen = new Set();

  /** "a", "a and b", "a, b and 3 more" */
  function listed(names, max = 3) {
    const shown = names.length > max ? [...names.slice(0, max - 1), `${names.length - max + 1} more`] : names;
    return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  }

  /** The sentences behind "Why here?", from Store.explainWeakArea. */
  function whyHere(topic) {
    const why = Store.explainWeakArea(topic, misses, Date.now(), outcomes);
    const count = (n, word, plural = word + 's') => `${n} ${n === 1 ? word : plural}`;
    const lines = [
      `Number ${why.rank} of ${why.of}, ordered by total misses: ${count(why.misses, 'miss', 'misses')} from ${count(why.questions, 'question')}.`
    ];
    if (why.repeats.length) {
      const times = why.repeats.map((n) => `${n}×`);
      lines.push(`Missed more than once: ${count(why.repeats.length, 'question')} (${listed(times, 5)}). Each miss counts.`);
    }
    if (why.guessed) {
      lines.push(`Includes ${count(why.guessed, 'question')} you guessed right, which ${why.guessed === 1 ? 'counts' : 'count'} as a miss.`);
    }
    if (why.tied.length) {
      lines.push(`Tied with ${listed(why.tied.map(Tax.label))}, so the order between them means nothing.`);
    }

    if (!why.retaken) {
      lines.push('No question here is marked “got it right” yet.');
      return lines;
    }
    lines.push(`You got ${count(why.retaken, 'question')} right on a retake. That does not move a topic in this list, which counts every miss.`);
    if (why.uncounted < why.retaken) {
      lines.push(`It does lower the topic in Study next, where recent misses weigh more: from ${why.focusBefore.toFixed(1)} to ${why.focusNow.toFixed(1)}.`);
    }
    if (why.uncounted) {
      lines.push(`Not counted in Study next: ${count(why.uncounted, 'question')} you answered from memory.`);
    }
    return lines;
  }

  function renderWeak() {
    const el = $('weakList');
    const ranked = Store.weakAreas(misses);

    const untagged = misses.filter(Store.isUntagged).length;
    if (!ranked.length && !untagged) {
      el.innerHTML = `<div class="empty">Log a few misses and your weak areas rank themselves here.</div>`;
      return;
    }
    const max = ranked[0]?.weight || 1;
    el.innerHTML = '';
    el.classList.remove('expanded');
    ranked.forEach(({ topic, weight, questions }, i) => {
      const meta = Tax.get(topic);
      const catId = meta?.category || 'concept';
      const repeats = weight > questions;
      const btn = document.createElement('button');
      btn.className = 'bar';
      btn.innerHTML = `
        <div class="fill" style="width:${Math.round((weight / max) * 100)}%"></div>
        <div class="row">
          <span class="name"><span class="dot" style="background:var(--cat-${catId})"></span>${esc(Tax.label(topic))}</span>
          <span class="count">${weight}</span>
        </div>
        <div class="cat">${esc(Tax.CATEGORY_LABELS[catId] || '')}${
          repeats ? ` · ${questions} question${questions > 1 ? 's' : ''}, ${weight} misses` : ''
        }</div>`;
      btn.addEventListener('click', () => filterRecent({ topic }));

      const why = document.createElement('button');
      why.type = 'button';
      why.className = 'link why-toggle';
      why.textContent = 'Why here?';
      why.setAttribute('aria-label', `Why here? ${Tax.label(topic)}`);
      const panel = document.createElement('div');
      panel.className = 'why-panel';
      panel.id = `why-${i}`;
      why.setAttribute('aria-controls', panel.id);
      const show = (open) => {
        panel.innerHTML = open ? whyHere(topic).map((line) => `<p>${esc(line)}</p>`).join('') : '';
        panel.hidden = !open;
        why.setAttribute('aria-expanded', String(open));
      };
      show(whyOpen.has(topic));
      why.addEventListener('click', () => {
        if (!whyOpen.delete(topic)) whyOpen.add(topic);
        show(whyOpen.has(topic));
      });

      const row = document.createElement('div');
      row.className = 'weak-row' + (i >= WEAK_VISIBLE ? ' bar-overflow' : '');
      row.append(btn, why, panel);
      el.appendChild(row);
    });

    if (ranked.length > WEAK_VISIBLE) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'show-more';
      const moreLabel = `show all ${ranked.length} topics`;
      more.textContent = moreLabel;
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', () => {
        const expanded = el.classList.toggle('expanded');
        more.setAttribute('aria-expanded', String(expanded));
        more.textContent = expanded ? 'show less' : moreLabel;
      });
      el.appendChild(more);
    }
    if (untagged) {
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'show-more';
      review.textContent = 'Review untagged questions (' + untagged + ')';
      review.addEventListener('click', () => {
        $('search').value = '';
        filterRecent({ topic: UNTAGGED });
        $('clearFilter').focus();
      });
      el.appendChild(review);
    }
  }

  function renderReasons() {
    const el = $('reasonList');
    const counts = new Map();
    for (const m of misses) {
      if (m.reason) counts.set(m.reason, (counts.get(m.reason) || 0) + 1);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    $('reasonCount').textContent = ranked.length ? ` · ${ranked.length}` : '';
    if (!ranked.length) {
      el.innerHTML = `<div class="empty">Pick a "why you missed it" reason when logging to see this.</div>`;
      return;
    }
    const max = ranked[0][1];
    el.innerHTML = ranked
      .map(
        ([id, count]) => `
      <button type="button" class="bar" data-reason="${esc(id)}">
        <div class="fill" style="width:${Math.round((count / max) * 100)}%"></div>
        <div class="row">
          <span class="name">${esc(Tax.reasonLabel(id))}</span>
          <span class="count">${count}</span>
        </div>
      </button>`
      )
      .join('');
    for (const btn of el.querySelectorAll('.bar')) {
      btn.addEventListener('click', () => {
        $('search').value = ''; // so the list opens with every record the bar counted
        filterRecent({ reason: btn.dataset.reason });
        $('clearFilter').focus(); // this bar is hidden now
      });
    }
  }

  /** Ranked counts of which stem discriminator each miss turned on. */
  function renderDiscList() {
    const el = $('discList');
    const counts = new Map();
    for (const m of misses) {
      if (m.disc) counts.set(m.disc, (counts.get(m.disc) || 0) + 1);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    $('discCount').textContent = ranked.length ? ` · ${ranked.length}` : '';
    if (!ranked.length) {
      el.innerHTML = `<div class="empty">Nothing detected yet — the tagger flags this from the question wording.</div>`;
      return;
    }
    const max = ranked[0][1];
    el.innerHTML = ranked
      .map(
        ([id, count]) => `
      <div class="bar" style="cursor:default">
        <div class="fill" style="width:${Math.round((count / max) * 100)}%"></div>
        <div class="row">
          <span class="name">${esc(Tax.discLabel(id))}</span>
          <span class="count">${count}</span>
        </div>
      </div>`
      )
      .join('');
  }

  /** "45s", "42.5s", "2m 05s". */
  function fmtSeconds(seconds) {
    const s = Math.round(seconds * 10) / 10;
    if (s < 60) return `${s}s`;
    const whole = Math.round(s);
    return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, '0')}s`;
  }

  /** Median answer time per topic, from the saved records. */
  function renderTimeByTopic() {
    const el = $('timeList');
    const { topics, timed, missing, untagged } = Store.timeByTopic(misses, outcomes);
    $('timeCount').textContent = topics.length ? ` · ${topics.length}` : '';

    const left = [];
    if (missing) left.push(`${count(missing, 'question', 'questions')} with no recorded time`);
    if (untagged) left.push(`${count(untagged, 'question', 'questions')} with no topic`);
    const leftOut = left.length ? `Left out: ${left.join(' and ')}.` : '';

    if (!topics.length) {
      el.innerHTML = `<div class="empty">No timed answers on tagged questions yet.${leftOut ? ' ' + leftOut : ''}</div>`;
      return;
    }
    el.innerHTML = `
      <table class="time-table" aria-label="Answer time by topic">
        <thead><tr>
          <th scope="col">Topic</th>
          <th scope="col">Median time</th>
          <th scope="col">Samples</th>
        </tr></thead>
        <tbody>${topics.map(({ topic, median, samples }) => {
          const catId = Tax.get(topic)?.category || 'concept';
          return `<tr>
            <th scope="row"><span class="dot" style="background:var(--cat-${catId})" aria-hidden="true"></span>${esc(Tax.label(topic))}</th>
            <td>${fmtSeconds(median)}</td>
            <td>${samples}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
      <p class="note">Based on ${count(timed, 'saved question', 'saved questions')}, one time each.
        A question can count toward more than one topic. ${leftOut}</p>`;
  }

  // ---- Insights (full-tab dashboard only) ------------------------------
  // Three cards computed from `misses` + `outcomes`. Every one of them
  // renders nothing (not even its own DOM nodes) unless isFull — the
  // container element that hosts them (#insights) stays empty and hidden
  // in the 400px popup, so those elements simply don't exist there.

  const MIN_INSIGHT_N = 5;
  // 'narrowed' (formerly 'unsure') — the toast's second button, picked when
  // you've cut the options down but aren't certain. Old outcome/miss records
  // still on disk with the literal 'unsure' are migrated to 'narrowed' on
  // every read (see store.js's normalizeMiss/normalizeOutcome), so nothing
  // downstream of Store.getAll() ever sees the old value.
  // 'intuition' (correct-only) and 'didnt-know'/'slip' (wrong-only) are the
  // newest picks — see the toast's CORRECT_DIALECT/WRONG_DIALECT in
  // outcomes.js. All pass through Store.getAll() with no migration (they
  // were never spelled anything else), so they need no special handling
  // here beyond being listed like every other level. 'slip' ("silly
  // mistake" — knew it, execution/attention failed) follows 'didnt-know's
  // own pattern exactly: wrong-only, same expected/labeling treatment.
  const CONFIDENCE_ORDER = ['knew', 'narrowed', 'guessed', 'memorized', 'intuition', 'didnt-know', 'slip'];
  const CONFIDENCE_LABELS = {
    knew: 'Knew it',
    narrowed: 'Between two',
    guessed: 'Guessed',
    memorized: 'Memorized',
    intuition: 'Intuition',
    'didnt-know': "Didn't know",
    slip: 'Silly mistake'
  };
  // Anchor accuracy each confidence level SHOULD land near — used only to
  // pick which level's actual accuracy is furthest off for the one-line
  // takeaway, never drawn on the chart itself. knew/memorized are near-
  // certain claims, so ~95%+ is the bar the spec itself names; narrowed is
  // partial knowledge; guessed is close to chance on 4-option MC. intuition
  // is a genuine-competence claim like knew/memorized, just recognition-
  // primed rather than reasoned, so it gets its own (slightly lower) bar
  // rather than sharing knew/memorized's 95. didnt-know and slip are both
  // wrong-only by construction (see outcomes.js) — their actual accuracy
  // will always read 0%, same band as guessed's near-chance expectation.
  const CONFIDENCE_EXPECTED = {
    knew: 95,
    memorized: 95,
    narrowed: 60,
    guessed: 30,
    intuition: 85,
    'didnt-know': 25,
    slip: 25
  };

  const insightEmptyHtml = () => `<div class="empty">not enough data yet — keep logging</div>`;
  const insightCardShell = (title, bodyHtml) =>
    `<section class="insight-card"><div class="minihead"><span class="label">${esc(title)}</span></div>${bodyHtml}</section>`;

  // Insight cards the reader switched to a table, kept across redraws.
  const insightTables = new Set();
  const switchLabel = (asTable) => (asTable ? 'Show as chart' : 'Show as table');

  /**
   * A chart and the same numbers as a table, with a button to swap them. The
   * other view is always `hidden`, so assistive tech never reads both. Pass
   * rows in the chart's order; the first cell of each is its row header.
   */
  function chartOrTable(id, title, chartHtml, headings, rows) {
    const asTable = insightTables.has(id);
    return `
      <div data-view="chart"${asTable ? ' hidden' : ''}>${chartHtml}</div>
      <div data-view="table"${asTable ? '' : ' hidden'}>
        <table class="time-table" aria-label="${esc(title)}">
          <thead><tr>${headings.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map(([head, ...cells]) =>
            `<tr><th scope="row">${esc(head)}</th>${cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`
          ).join('')}</tbody>
        </table>
      </div>
      <button type="button" class="show-more" data-insight="${esc(id)}" data-title="${esc(title)}"
        aria-label="${switchLabel(asTable)}: ${esc(title)}">${switchLabel(asTable)}</button>`;
  }

  $('insights').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-insight]');
    if (!btn) return;
    const asTable = !insightTables.delete(btn.dataset.insight);
    if (asTable) insightTables.add(btn.dataset.insight);
    // Swap in place rather than redraw, so the button keeps focus.
    const card = btn.closest('.insight-card');
    card.querySelector('[data-view="chart"]').hidden = asTable;
    card.querySelector('[data-view="table"]').hidden = !asTable;
    btn.textContent = switchLabel(asTable);
    btn.setAttribute('aria-label', `${switchLabel(asTable)}: ${btn.dataset.title}`);
  });

  /**
   * Card 1 — for each confidence level with outcomes on file, % of those
   * outcomes that were actually correct, plus n. The point: "knew it"
   * should be ~95%+ correct; a lower number means self-assessment (not
   * knowledge) is the thing that's broken.
   */
  function renderCalibrationCard() {
    const withConfidence = outcomes.filter((o) => o && CONFIDENCE_ORDER.includes(o.confidence));
    if (withConfidence.length < MIN_INSIGHT_N) {
      return insightCardShell('Confidence calibration', insightEmptyHtml());
    }

    const rows = CONFIDENCE_ORDER.map((level) => {
      const items = withConfidence.filter((o) => o.confidence === level);
      if (!items.length) return null;
      const correct = items.filter((o) => o.outcome === 'correct').length;
      return { level, n: items.length, correct, pct: Math.round((correct / items.length) * 100) };
    }).filter(Boolean);

    let worst = rows[0];
    for (const r of rows) {
      const gap = Math.abs(r.pct - CONFIDENCE_EXPECTED[r.level]);
      const worstGap = Math.abs(worst.pct - CONFIDENCE_EXPECTED[worst.level]);
      if (gap > worstGap) worst = r;
    }
    const takeaway = `Biggest gap: "${CONFIDENCE_LABELS[worst.level]}" — expected ~${CONFIDENCE_EXPECTED[worst.level]}%+ correct, actual ${worst.pct}% (n=${worst.n}).`;

    const bars = rows
      .map(
        (r) => `
      <div class="calib-row">
        <span class="calib-label">${esc(CONFIDENCE_LABELS[r.level])}</span>
        <div class="calib-bar"><div class="calib-fill" style="width:${r.pct}%"></div></div>
        <span class="calib-pct">${r.pct}%</span>
        <span class="calib-n">n=${r.n}</span>
      </div>`
      )
      .join('');

    return insightCardShell(
      'Confidence calibration',
      chartOrTable(
        'calibration',
        'Confidence calibration',
        `<div class="calib-chart">${bars}</div>`,
        ['Confidence', 'Correct', 'Answers', 'Accuracy'],
        rows.map((r) => [CONFIDENCE_LABELS[r.level], r.correct, r.n, `${r.pct}%`])
      ) + `<p class="insight-takeaway">${esc(takeaway)}</p>`
    );
  }

  const missesByFp = () => new Map(misses.filter((m) => m.fp).map((m) => [m.fp, m]));
  /** An outcome's topics: those of its saved miss, else what its question text suggests. */
  const outcomeTopics = (o, linked) =>
    linked && linked.topics && linked.topics.length
      ? linked.topics
      : Tax.detectWeighted({ question: o.questionSnippet }).apply;

  // Kept across redraws, like insightTables.
  let mistakeRating = 8;
  let allMistakes = false;
  const MISTAKES_SHOWN = 5;

  /**
   * Wrong answers you were sure of. Uses the 1-10 rating only, so incorrect
   * outcomes without one are counted below the list instead.
   */
  function renderMistakesCard() {
    const options = [5, 6, 7, 8, 9, 10]
      .map((n) => `<option value="${n}"${n === mistakeRating ? ' selected' : ''}>${n}${n < 10 ? ' or higher' : ''}</option>`)
      .join('');
    return insightCardShell(
      'Confident mistakes',
      `<label class="mistake-rating">You rated your confidence <select id="mistakeRating">${options}</select></label>
      <div id="mistakeList">${mistakesHtml()}</div>`
    );
  }

  function mistakesHtml() {
    const { items, rated, unrated } = Store.confidentMistakes(outcomes, mistakeRating);
    const missByFp = missesByFp();
    const shown = allMistakes ? items : items.slice(0, MISTAKES_SHOWN);
    const rows = shown.map((o) => {
      const linked = missByFp.get(o.fp);
      const topics = (outcomeTopics(o, linked) || []).map(Tax.label).join(', ');
      const question = truncate(o.questionSnippet || (linked && linked.question) || 'Question text not saved', 110);
      return `
        <li class="mistake">
          <span class="mistake-meta"><b>${o.confNum}/10</b> · ${esc(fmtDate(o.ts))}${topics ? ` · ${esc(topics)}` : ''}</span>
          <span class="mistake-q">${esc(question)}</span>
          ${linked
            ? `<button type="button" class="link" data-mistake="${esc(linked.id)}" aria-label="Open saved miss: ${esc(question)}">Open saved miss</button>`
            : '<span class="mistake-meta">No saved miss</span>'}
        </li>`;
    });
    const list = rows.length
      ? `<ul class="mistakes">${rows.join('')}</ul>`
      : `<div class="empty">${rated ? 'No wrong answers with this rating.' : 'No wrong answers with a 1-10 rating yet.'}</div>`;
    const more = items.length > MISTAKES_SHOWN
      ? `<button type="button" class="show-more" id="mistakesMore" aria-expanded="${allMistakes}">${allMistakes ? 'show fewer' : `show all ${items.length}`}</button>`
      : '';
    const left = unrated
      ? `<p class="insight-takeaway">${unrated} wrong answer${unrated === 1 ? ' has' : 's have'} no 1-10 rating and ${unrated === 1 ? 'is' : 'are'} left out.</p>`
      : '';
    return list + more + left;
  }

  $('insights').addEventListener('change', (e) => {
    if (e.target.id !== 'mistakeRating') return;
    mistakeRating = Number(e.target.value);
    allMistakes = false;
    $('mistakeList').innerHTML = mistakesHtml();
  });
  $('insights').addEventListener('click', (e) => {
    if (e.target.id === 'mistakesMore') {
      allMistakes = !allMistakes;
      $('mistakeList').innerHTML = mistakesHtml();
      $('mistakesMore').focus();
      return;
    }
    const open = e.target.closest('[data-mistake]');
    const card = open && showInRecent(open.dataset.mistake);
    if (card) {
      card.tabIndex = -1;
      card.focus();
    }
  });

  /**
   * Card 2 — per-topic correct/incorrect split across outcomes. Topic comes
   * from the MISS record sharing the outcome's fp (the same question,
   * logged and tagged at some point) when one exists; otherwise falls back
   * to weighted keyword detection on the outcome's own question snippet.
   * Top 12 topics by outcome count. A topic whose correct outcomes are
   * mostly 'memorized' confidence gets an extra "hollow" tag — those are
   * answer-recognition rights, not evidence the material's actually known.
   */
  function renderTopicAccuracyCard() {
    if (outcomes.length < MIN_INSIGHT_N) {
      return insightCardShell('Accuracy by topic', insightEmptyHtml());
    }

    const missByFp = missesByFp();
    const tally = new Map(); // topic -> { correct, incorrect, memorizedCorrect }
    for (const o of outcomes) {
      if (!o) continue;
      const topics = outcomeTopics(o, missByFp.get(o.fp));
      if (!topics || !topics.length) continue;
      const isCorrect = o.outcome === 'correct';
      for (const t of topics) {
        const prev = tally.get(t) || { correct: 0, incorrect: 0, memorizedCorrect: 0 };
        if (isCorrect) {
          prev.correct++;
          if (o.confidence === 'memorized') prev.memorizedCorrect++;
        } else {
          prev.incorrect++;
        }
        tally.set(t, prev);
      }
    }

    const ranked = [...tally.entries()]
      .map(([topic, v]) => ({ topic, ...v, total: v.correct + v.incorrect }))
      .sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic))
      .slice(0, 12);

    if (!ranked.length) {
      return insightCardShell('Accuracy by topic', insightEmptyHtml());
    }

    const max = Math.max(...ranked.map((r) => r.total));
    const rows = ranked
      .map((r) => {
        const catId = Tax.get(r.topic)?.category || 'concept';
        const hollow = r.correct > 0 && r.memorizedCorrect / r.correct >= 0.4;
        const correctPct = (r.correct / max) * 100;
        const incorrectPct = (r.incorrect / max) * 100;
        return `
      <div class="topic-row">
        <span class="topic-name">
          <span class="dot" style="background:var(--cat-${catId})"></span>${esc(Tax.label(r.topic))}${
          hollow ? ' <span class="hollow-tag">hollow</span>' : ''
        }
        </span>
        <div class="topic-bar">
          <div class="topic-correct" style="width:${correctPct}%"></div>
          <div class="topic-incorrect" style="width:${incorrectPct}%"></div>
        </div>
        <span class="topic-n">n=${r.total}</span>
      </div>`;
      })
      .join('');

    return insightCardShell('Accuracy by topic', `<div class="topic-chart">${rows}</div>`);
  }

  const fmtMonthDay = (ts) => {
    const d = new Date(ts);
    return String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
  };

  /**
   * Card 3 — last 10 study sessions (Store.sessionize), oldest to newest, one
   * column per session sized by miss count. Shaky "rights" are already
   * counted as misses inside `misses`/sessionize, nothing extra to do here.
   */
  function renderSessionsCard() {
    const sessions = Store.sessionize(misses);
    if (sessions.length < MIN_INSIGHT_N) {
      return insightCardShell('Sessions timeline', insightEmptyHtml());
    }

    const shown = sessions.slice(0, 10).slice().reverse(); // most recent 10, oldest -> newest
    const max = Math.max(...shown.map((s) => s.misses.length), 1);
    const cols = shown
      .map((s) => {
        const n = s.misses.length;
        const h = Math.max(Math.round((n / max) * 100), 6);
        return `
      <div class="session-col">
        <div class="session-track">
          <span class="session-n">${n}</span>
          <div class="session-bar" style="height:${h}%"></div>
        </div>
        <span class="session-date">${esc(fmtMonthDay(s.end))}</span>
      </div>`;
      })
      .join('');

    return insightCardShell(
      'Sessions timeline',
      chartOrTable(
        'sessions',
        'Sessions timeline',
        `<div class="sessions-chart">${cols}</div>`,
        ['Session', 'Misses'],
        shown.map((s) => [fmtMonthDay(s.end), s.misses.length])
      )
    );
  }

  function renderInsights() {
    const el = $('insights');
    if (!isFull) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.innerHTML = renderCalibrationCard() + renderMistakesCard() + renderTopicAccuracyCard() + renderSessionsCard();
    el.hidden = false;
  }

  /**
   * Debrief card: the newest study session (Store.sessionize), clustered by
   * topic, shown only while it still has untriaged misses in it. Capture and
   * learning are separate moments — this is where the learning moment
   * happens, once, after the session instead of question-by-question.
   */
  function renderDebriefCard() {
    const el = $('debriefCard');
    const sessions = Store.sessionize(misses);
    const newest = sessions[0];
    if (!newest) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const untriaged = newest.misses.filter((m) => !m.triaged);
    if (!untriaged.length) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }

    // Rank topics by how often they occur in this session, then give each
    // miss to its single highest-ranked topic so clusters partition the
    // session instead of overlapping.
    const topicCounts = new Map();
    for (const m of newest.misses) {
      for (const t of m.topics || []) topicCounts.set(t, (topicCounts.get(t) || 0) + 1);
    }
    const rankedTopics = [...topicCounts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    );
    const topicRank = new Map(rankedTopics.map(([t], i) => [t, i]));

    const clusters = new Map(); // topic id -> misses[]
    const untopicked = [];
    for (const m of newest.misses) {
      const ts = m.topics || [];
      if (!ts.length) {
        untopicked.push(m);
        continue;
      }
      let best = ts[0];
      for (const t of ts) {
        if ((topicRank.get(t) ?? Infinity) < (topicRank.get(best) ?? Infinity)) best = t;
      }
      if (!clusters.has(best)) clusters.set(best, []);
      clusters.get(best).push(m);
    }

    const clusterTopics = rankedTopics.map(([t]) => t).filter((t) => clusters.has(t));
    const kTopics = clusterTopics.length + (untopicked.length ? 1 : 0);
    const n = newest.misses.length;

    const header = `Last session · ${fmtDate(newest.end)} · ${n} miss${n === 1 ? '' : 'es'} in ${kTopics} topic${
      kTopics === 1 ? '' : 's'
    }`;

    const body =
      clusterTopics.map((topic) => renderDebriefCluster(topic, clusters.get(topic))).join('') +
      (untopicked.length ? renderDebriefCluster(null, untopicked) : '');

    el.innerHTML = `<div class="debrief-head">${esc(header)}</div>${body}`;
    el.hidden = false;
    wireDebriefCard(el);
  }

  function renderDebriefCluster(topic, clusterMisses) {
    const catId = topic ? Tax.get(topic)?.category || 'concept' : 'concept';
    const label = topic ? Tax.label(topic) : 'Untagged';
    const total = clusterMisses.length;
    const toReview = clusterMisses.filter((m) => !m.triaged).length;
    const status = !toReview
      ? `${total} reviewed`
      : toReview === total
        ? `${total} to review`
        : `${toReview} of ${total} to review`;

    const rows = clusterMisses
      .map(
        (m) => `
        <div class="debrief-row" data-id="${esc(m.id)}">
          <span class="debrief-q">${
            !m.triaged ? '<span class="dot-untriaged">•</span>' : ''
          }${m.shaky ? '<span class="guessed-pill">guessed</span> ' : ''}${
            m.confidence === 'memorized' ? '<span class="memorized-pill">memorized</span> ' : ''
          }${
            m.partial ? `<span class="partial-pill${m.partial.got === m.partial.of ? ' full' : ''}">${m.partial.got}/${m.partial.of}</span> ` : ''
          }${m.qnum !== null && m.qnum !== undefined ? `${qnumPillHtml(m)} ` : ''}${esc(truncate(m.question, 70))}</span>
          ${m.notes ? `<div class="debrief-note">“${esc(truncate(m.notes, 90))}”</div>` : ''}
          <div class="debrief-actions">
            <button class="link" data-act="triage" data-id="${esc(m.id)}">triage</button>
            <button class="link" data-act="right" data-id="${esc(m.id)}">✓ got it right</button>
          </div>
        </div>`
      )
      .join('');

    return `
      <details class="debrief-cluster">
        <summary class="debrief-summary">
          <span class="dot" style="background:var(--cat-${catId})"></span>
          <span class="name">${esc(label)}</span>
          <span class="count">${status}</span>
        </summary>
        ${rows}
        <button class="link cluster-review" data-act="cluster-review">mark cluster reviewed</button>
      </details>`;
  }

  function wireDebriefCard(el) {
    for (const btn of el.querySelectorAll('[data-act="right"]')) {
      btn.addEventListener('click', async () => {
        await Store.markRight(btn.dataset.id);
        await load();
      });
    }
    for (const btn of el.querySelectorAll('[data-act="triage"]')) {
      btn.addEventListener('click', () => openInlineEditorFor(btn.dataset.id));
    }
    for (const btn of el.querySelectorAll('[data-act="cluster-review"]')) {
      btn.addEventListener('click', async () => {
        const cluster = btn.closest('.debrief-cluster');
        const ids = [...cluster.querySelectorAll('.debrief-row')].map((r) => r.dataset.id);
        for (const id of ids) await Store.updateMiss(id, { triaged: true });
        await load();
      });
    }
  }

  /** Show a saved miss in the Recent tab, however far down the list it is. */
  function showInRecent(id) {
    $('search').value = '';
    filterRecent();
    const index = misses.findIndex((m) => m.id === id);
    if (index >= recentLimit) renderRecent(index + 1);
    const card = [...document.querySelectorAll('#recentList .card')].find((c) => c.dataset.id === id);
    if (card) card.scrollIntoView({ block: 'center' });
    return card;
  }

  /** Jump to a card in the Recent tab and open its inline editor — the
   *  debrief's [triage] action. */
  function openInlineEditorFor(id) {
    const card = showInRecent(id);
    if (!card) return;
    const editBtn = card.querySelector('[data-act="edit"]');
    if (editBtn) editBtn.click();
  }

  /** The "what to actually do next" card: recency-ranked topics, memorized facts, stubborn questions. */
  function renderFocusCard() {
    const el = $('focusCard');
    const focus = Store.focusTopics(misses, Date.now(), outcomes).slice(0, 3);
    const facts = misses.filter((m) => m.fact).slice(0, 5);
    // Array.filter passes (element, index, array) — call isStubborn through
    // an arrow so the numeric index can't clobber its `memorized` default.
    const stubborn = misses.filter((m) => isStubborn(m)).slice(0, 3);
    const callout = discCallout();

    if (!focus.length && !facts.length && !stubborn.length && !callout) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }

    const sections = [];
    if (callout) {
      sections.push(
        `<div class="focus-callout">⚠ ${callout.n} recent misses turned on ${esc(
          Tax.discLabel(callout.disc).toUpperCase()
        )}</div>`
      );
    }

    if (focus.length) {
      sections.push(`
        <details class="focus-section" open>
          <summary class="minihead"><span class="label">Study next</span></summary>
          ${focus
            .map((f) => {
              const catId = Tax.get(f.topic)?.category || 'concept';
              const notes = misses
                .filter((m) => (m.topics || []).includes(f.topic) && m.notes)
                .sort((a, b) => b.ts - a.ts)
                .slice(0, 2);
              return `
                <button class="focus-topic" data-topic="${esc(f.topic)}">
                  <span class="name"><span class="dot" style="background:var(--cat-${catId})"></span>${esc(Tax.label(f.topic))}</span>
                  ${notes.map((n) => `<div class="focus-note">“${esc(truncate(n.notes, 90))}”</div>`).join('')}
                </button>`;
            })
            .join('')}
        </details>`);
    }

    if (facts.length) {
      sections.push(`
        <details class="focus-section">
          <summary class="minihead"><span class="label">Memorize <span class="count">· ${facts.length}</span></span></summary>
          <ul class="focus-facts">
            ${facts
              .map((m) => `<li>${attemptsOf(m).length >= 2 ? '⚠ ' : ''}${esc(m.fact)}</li>`)
              .join('')}
          </ul>
        </details>`);
    }

    if (stubborn.length) {
      sections.push(`
        <details class="focus-section">
          <summary class="minihead"><span class="label">Stubborn questions <span class="count">· ${stubborn.length}</span></span></summary>
          <p class="focus-sub">Missed 3+ times — change how you study these, not how often.</p>
          ${stubborn
            .map((m) => {
              const url = safeUrl(m.url);
              return `
                <div class="focus-stubborn">
                  <span class="q">${esc(truncate(m.question, 70))}</span>
                  <span class="repeat-pill">missed ${attemptsOf(m).length}×</span>
                  <button class="link" data-act="right" data-id="${esc(m.id)}">✓ got it right</button>
                  ${url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noreferrer">retake ↗</a>` : ''}
                </div>`;
            })
            .join('')}
        </details>`);
    }

    el.innerHTML = sections.join('');
    el.hidden = false;

    for (const btn of el.querySelectorAll('.focus-topic')) {
      btn.addEventListener('click', () => filterRecent({ topic: btn.dataset.topic }));
    }
    for (const btn of el.querySelectorAll('[data-act="right"]')) {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await Store.markRight(btn.dataset.id);
        await load();
      });
    }
  }

  /** Open Recent on one topic, one reason, or everything. Replaces any earlier filter. */
  function filterRecent({ topic = null, reason = null } = {}) {
    topicFilter = topic;
    reasonFilter = reason;
    switchTab('recent');
    renderRecent();
  }

  // Filter changes start over. Data refreshes keep the range already opened.
  function renderRecent(limit = RECENT_BATCH) {
    recentLimit = limit;
    const el = $('recentList');
    const query = $('search').value;
    $('clearSearch').hidden = !query;
    const q = query.trim().toLowerCase();

    $('filterbar').hidden = !topicFilter && !reasonFilter;
    if (topicFilter) $('filterLabel').textContent = topicFilter === UNTAGGED ? 'Untagged' : Tax.label(topicFilter);
    else if (reasonFilter) $('filterLabel').textContent = Tax.reasonLabel(reasonFilter);

    let rows = misses;
    if (topicFilter === UNTAGGED) rows = rows.filter(Store.isUntagged);
    else if (topicFilter) rows = rows.filter((m) => (m.topics || []).includes(topicFilter));
    else if (reasonFilter) rows = rows.filter((m) => m.reason === reasonFilter);
    if (q) {
      rows = rows.filter((m) =>
        [m.question, m.yourAnswer, m.correctAnswer, m.notes, m.exam,
          ...(m.topics || []).map(Tax.label), Tax.reasonLabel(m.reason)]
          .join(' ')
          .toLowerCase()
          .includes(q)
      );
    }

    const more = $('recentMore');
    function appendBatch(start) {
      const end = Math.min(recentLimit, rows.length);
      for (const m of rows.slice(start, end)) el.appendChild(renderCard(m));
      $('recentCount').textContent = `Showing ${end} of ${rows.length}`;
      more.hidden = end === rows.length;
    }

    el.replaceChildren();
    appendBatch(0);
    if (!rows.length) {
      el.innerHTML = `<div class="empty">${
        misses.length ? 'Nothing matches that filter.' : 'No misses logged yet.'
      }</div>`;
    }

    more.onclick = () => {
      const start = recentLimit;
      if (start >= rows.length) return;
      recentLimit += RECENT_BATCH;
      appendBatch(start);
      const first = el.children[start];
      first.tabIndex = -1;
      first.focus();
    };
  }

  function renderCard(m) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.id = m.id;
    const n = attemptsOf(m).length;
    const rights = rightsOf(m).length;
    const url = safeUrl(m.url);
    const savedDate = new Date(m.ts);
    const exactDate = savedDate.toLocaleDateString();
    const dateTime = Number.isFinite(savedDate.getTime()) ? ` datetime="${esc(savedDate.toISOString())}"` : '';
    card.innerHTML = `
      <div class="meta">
        <span>${esc(m.exam || 'untagged')} · ${esc(m.host || '')}</span>
        <span>${rights ? `<span class="rights-pill">✓${rights}</span> · ` : ''}${
      n > 1 ? `<span class="repeat-pill">missed ${n}×</span> · ` : ''
    }${m.shaky ? `<span class="guessed-pill">guessed</span> · ` : ''}${
      m.confidence === 'memorized' ? `<span class="memorized-pill">memorized</span> · ` : ''
    }${
      m.partial ? `<span class="partial-pill${m.partial.got === m.partial.of ? ' full' : ''}">${m.partial.got}/${m.partial.of}</span> · ` : ''
    }${m.qnum !== null && m.qnum !== undefined ? `${qnumPillHtml(m)} · ` : ''}${
      Number.isFinite(m.seconds) ? `${esc(m.seconds)}s · ` : ''
    }<time class="card-date"${dateTime} title="${esc(exactDate)}" aria-label="${esc(exactDate)}">${esc(fmtDate(m.ts))}</time></span>
      </div>
      <div class="q clamp">${esc(m.question) || '<i>no question text</i>'}</div>
      <div class="ans">
        <span class="wrong">You: ${esc(m.yourAnswer) || '—'}</span>
        &nbsp;·&nbsp;
        <span class="right">Correct: ${esc(m.correctAnswer) || '—'}</span>
      </div>
      ${m.reason ? `<div class="note">${esc(Tax.reasonLabel(m.reason))}</div>` : ''}
      ${m.fact ? `<div class="fact-line"><span class="fact-tag">MEMORIZE</span>${esc(m.fact)}</div>` : ''}
      ${m.notes ? `<div class="note">“${esc(m.notes)}”</div>` : ''}
      <div class="tags">
        ${m.disc ? `<span class="tagchip disc-tag">turns on: ${esc(Tax.discLabel(m.disc))}</span>` : ''}
        ${(m.topics || []).map((t) => `<span class="tagchip">${esc(Tax.label(t))}</span>`).join('')}
      </div>
      <div class="actions">
        <button class="link" data-act="expand">Show full</button>
        <button class="link" data-act="edit">Edit</button>
        <button class="link" data-act="right">✓ got it right</button>
        ${url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noreferrer">Open source</a>` : ''}
        <button class="link danger" data-act="delete">Delete</button>
      </div>`;

    const expand = card.querySelector('[data-act="expand"]');
    expand.setAttribute('aria-expanded', 'false');
    expand.addEventListener('click', () => {
      const body = card.querySelector('.q');
      body.classList.toggle('clamp');
      const expanded = !body.classList.contains('clamp');
      expand.setAttribute('aria-expanded', String(expanded));
      expand.textContent = expanded ? 'Collapse' : 'Show full';
    });

    card.querySelector('[data-act="edit"]').addEventListener('click', () => {
      const form = renderEditor(m);
      card.replaceWith(form);
      form.querySelector('.ed').focus();
    });

    card.querySelector('[data-act="right"]').addEventListener('click', async () => {
      await Store.markRight(m.id);
      await load();
    });

    card.querySelector('[data-act="delete"]').addEventListener('click', () => askDelete(card, m));

    return card;
  }

  /** Says what a delete removes, in the card, before doing it. */
  function askDelete(card, m) {
    const canUndo = consent === 'agreed'; // Undo saves, so it needs your agreement
    const shared = m.fp && misses.some((x) => x.id !== m.id && x.fp === m.fp);
    const box = document.createElement('div');
    box.className = 'confirm';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Delete this record?');
    box.innerHTML = `
      <p><b>Delete this record?</b> ${shared
        ? 'It is also removed from the daily copies and future exports. Another record has the same question, so the answer-log entry they share stays.'
        : 'Its answer-log entry is deleted too, and it is removed from the daily copies and future exports.'}
      ${canUndo
        ? 'You can undo for 8 seconds, while this window stays open.'
        : 'This cannot be undone, because saving is off.'}</p>
      <div class="consent-actions">
        <button type="button" class="btn danger" data-act="delete-yes">Delete</button>
        <button type="button" class="btn" data-act="keep">Keep</button>
      </div>`;
    const actions = card.querySelector('.actions');
    actions.hidden = true;
    card.appendChild(box);
    const keepRecord = () => {
      box.remove();
      actions.hidden = false;
      actions.querySelector('[data-act="delete"]').focus();
    };
    box.querySelector('[data-act="keep"]').addEventListener('click', keepRecord);
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      keepRecord();
    });
    box.querySelector('[data-act="delete-yes"]').addEventListener('click', async () => {
      const at = [...card.parentNode.children].indexOf(card);
      await Store.deleteMiss(m.id);
      if (canUndo) showUndoToast(m);
      else showMessage('Miss deleted.');
      await load();
      if (canUndo) $('toastUndo').focus();
      else focusCardAt(at);
    });
    box.querySelector('[data-act="keep"]').focus();
    box.scrollIntoView({ block: 'nearest' });
  }

  function focusCardAt(i) {
    const cards = document.querySelectorAll('#recentList .card');
    const target = cards[Math.min(i, cards.length - 1)];
    (target ? target.querySelector('[data-act="delete"]') : $('savingRow').hidden ? $('expand') : $('savingText')).focus();
  }

  let topicHintNumber = 0;

  /** Inline edit form — replaces the card in place. */
  function renderEditor(m) {
    const hintId = `topic-hint-${++topicHintNumber}`;
    const form = document.createElement('div');
    form.className = 'card editing';
    let topics = new Set(m.topics || []);

    form.innerHTML = `
      <label class="f">Question</label>
      <textarea class="ed" data-k="question" rows="4" aria-label="Question"></textarea>
      <div class="pair">
        <div>
          <label class="f">You picked</label>
          <textarea class="ed autogrow" data-k="yourAnswer" rows="1" aria-label="You picked"></textarea>
        </div>
        <div>
          <label class="f">Correct</label>
          <textarea class="ed autogrow" data-k="correctAnswer" rows="1" aria-label="Correct"></textarea>
        </div>
      </div>
      <label class="f">Topics</label>
      <div class="tags" data-role="chips"></div>
      <input type="text" list="cb-topics" placeholder="Add a topic…" data-role="addTopic" aria-label="Add a topic" aria-describedby="${hintId}">
      <span class="note" id="${hintId}" role="status"></span>
      <label class="f">Why you missed it</label>
      <select class="ed" data-k="reason" aria-label="Why you missed it">
        <option value="">—</option>
        ${Tax.REASONS.map((r) => `<option value="${r.id}">${esc(r.label)}</option>`).join('')}
      </select>
      <label class="f">Turns on</label>
      <select class="ed" data-k="disc" aria-label="Turns on">
        <option value="">—</option>
        ${Tax.DISCRIMINATORS.map((d) => `<option value="${d.id}">${esc(d.label)}</option>`).join('')}
      </select>
      <label class="f">Fact to memorize</label>
      <textarea class="ed autogrow mono" data-k="fact" aria-label="Fact to memorize" rows="1" placeholder="The exact limit/number this hinged on…"></textarea>
      <label class="f">Note</label>
      <textarea class="ed" data-k="notes" rows="2" aria-label="Note"></textarea>
      <div class="actions">
        <button class="btn small primary" data-act="save">Save</button>
        <button class="btn small" data-act="cancel">Cancel</button>
      </div>`;

    // Values go in via .value, never innerHTML — no escaping games.
    for (const f of form.querySelectorAll('.ed')) {
      f.value = m[f.dataset.k] || '';
      if (f.classList.contains('autogrow')) autogrow(f);
    }
    for (const f of form.querySelectorAll('textarea.autogrow')) {
      f.addEventListener('input', () => autogrow(f));
    }

    const chips = form.querySelector('[data-role="chips"]');
    function drawChips() {
      chips.innerHTML = '';
      if (!topics.size) chips.innerHTML = '<span class="note">No topics</span>';
      for (const id of topics) {
        const b = document.createElement('button');
        b.className = 'tagchip removable';
        b.textContent = Tax.label(id) + ' ×';
        b.setAttribute('aria-label', `Remove topic ${Tax.label(id)}`);
        b.title = 'Remove';
        b.addEventListener('click', () => {
          topics.delete(id);
          drawChips();
        });
        chips.appendChild(b);
      }
    }
    drawChips();

    const add = form.querySelector('[data-role="addTopic"]');
    const hint = form.querySelector('#' + hintId);
    function matchTopic() {
      const label = add.value.trim().toLowerCase();
      return Tax.TOPICS.find(t => t.label.toLowerCase() === label);
    }
    function clearHint() {
      hint.textContent = '';
      add.removeAttribute('aria-invalid');
    }
    function addTopic() {
      const hit = matchTopic();
      if (!hit && add.value.trim()) {
        add.setAttribute('aria-invalid', 'true');
        if (!hint.textContent) hint.textContent = 'Choose a topic from the suggestions.';
        return false;
      }
      clearHint();
      if (hit) {
        topics.add(hit.id);
        drawChips();
      }
      add.value = '';
      return true;
    }
    add.addEventListener('change', addTopic);
    add.addEventListener('input', () => {
      if (hint.textContent && (!add.value.trim() || matchTopic())) clearHint();
    });

    form.querySelector('[data-act="cancel"]').addEventListener('click', () => {
      const card = renderCard(m);
      form.replaceWith(card);
      card.querySelector('[data-act="edit"]').focus();
    });

    form.querySelector('[data-act="save"]').addEventListener('click', async () => {
      if (!addTopic()) {
        add.focus();
        return;
      }
      // Saving the inline editor IS the triage step — the debrief's [triage]
      // action lands here, and this is what should clear the untriaged marker.
      // Only write what you changed here: the study page may have filled in
      // other fields since this form opened.
      const patch = { triaged: true };
      if (String([...topics]) !== String(m.topics || [])) patch.topics = [...topics];
      for (const f of form.querySelectorAll('.ed')) {
        if (f.value.trim() !== String(m[f.dataset.k] || '').trim()) patch[f.dataset.k] = f.value.trim();
      }
      await Store.updateMiss(m.id, patch);
      await load();
      document.querySelector(`#recentList [data-id="${CSS.escape(m.id)}"] [data-act="edit"]`)?.focus();
    });

    return form;
  }

  function switchTab(name) {
    for (const t of document.querySelectorAll('.tab')) {
      const selected = t.dataset.tab === name;
      t.classList.toggle('active', selected);
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
    }
    for (const p of document.querySelectorAll('.pane')) {
      p.hidden = p.id !== 'tab-' + name;
    }
    if (name === 'data') showStorageUsage();
  }

  // ---- events ---------------------------------------------------------
  // A refused write (storage full or broken) used to do nothing visible.
  window.addEventListener('unhandledrejection', (e) => {
    clearTimeout(undoTimer);
    undoRecord = null;
    $('toastMsg').textContent = e.reason && e.reason.name === 'CertBuddyNotAgreed'
      ? 'Saving is off, so that change was not saved.'
      : "Couldn't save that change. Try exporting your data.";
    $('toastUndo').hidden = true;
    $('toast').hidden = false;
  });

  // The first click of a double click re-renders the list, so the second one
  // lands on a fresh button: another right, or another card's Delete.
  document.addEventListener(
    'click',
    (e) => {
      if (e.detail > 1 && e.target.closest('[data-act="right"], [data-act="delete"], [data-act="delete-yes"]')) e.stopPropagation();
    },
    true
  );

  $('cb-topics').innerHTML = Tax.TOPICS.map(
    (t) => `<option value="${esc(t.label)}"></option>`
  ).join('');

  const tabs = [...$('tabsNav').querySelectorAll('.tab')];
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    tab.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      let next;
      switch (e.key) {
        case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break;
        case 'ArrowRight': next = (index + 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      e.preventDefault();
      switchTab(tabs[next].dataset.tab);
      tabs[next].focus();
    });
  });

  $('search').addEventListener('input', () => renderRecent());
  $('search').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !e.currentTarget.value) return;
    e.preventDefault();
    e.currentTarget.value = '';
    renderRecent();
  });

  $('clearSearch').addEventListener('click', () => {
    $('search').value = '';
    renderRecent();
    $('search').focus();
  });

  $('clearFilter').addEventListener('click', () => {
    filterRecent();
    $('search').focus(); // the clear button is hidden now
  });

  $('expand').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/popup/popup.html?view=full') });
    window.close();
  });

  // v0.21.0 capture-mode toggle. No full load()/render() needed on a
  // click — just re-mark which segment is active, same "cheap local
  // update" shape as switchTab's active-class toggling above.
  const modeToggleButtons = document.querySelectorAll('.mode-toggle button');
  const markActiveMode = (m) => {
    modeToggleButtons.forEach((b) => {
      const active = b.dataset.mode === m;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  };
  Store.getMode().then(markActiveMode);
  modeToggleButtons.forEach((b) => {
    b.addEventListener('click', async () => {
      const m = await Store.setMode(b.dataset.mode);
      markActiveMode(m.mode);
    });
  });

  $('export').addEventListener('click', async () => {
    await exportNow();
    const count = misses.length;
    $('dataMsg').textContent = `Exported ${count} question${count === 1 ? '' : 's'}.`;
    await load(); // clears the export nudge
  });

  $('exportSummary').addEventListener('click', async () => {
    const button = $('exportSummary');
    button.disabled = true;
    try {
      // Read fresh records, but do not call exportJson() or load(): a summary
      // is not a backup and must not change the export reminder or snapshots.
      const csv = Store.topicSummaryCsv(await Store.getMisses(), Tax.TOPICS);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `cert-buddy-topic-summary-${new Date().toISOString().slice(0, 10)}.csv`;
      try {
        a.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
      $('dataMsg').textContent = 'Study summary exported. Export JSON for a full backup.';
    } catch (err) {
      $('dataMsg').textContent = 'Could not export the study summary. Please try again.';
    } finally {
      button.disabled = false;
    }
  });

  $('toastUndo').addEventListener('click', async () => {
    if (!undoRecord) return;
    clearTimeout(undoTimer);
    const record = undoRecord;
    undoRecord = null;
    $('toast').hidden = true;
    await Store.restoreMiss(record);
    await load();
    // If the question had been saved again, the two are now one card under the newer id.
    const id = (misses.find((m) => m.id === record.id) || misses.find((m) => m.fp === record.fp) || {}).id;
    const card = [...document.querySelectorAll('#recentList .card')].find((c) => c.dataset.id === id);
    (card ? card.querySelector('[data-act="delete"]') : $('search')).focus();
  });

  // The real file input is hidden, so let the keyboard reach it via its label.
  $('importBtn').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    $('importFile').click();
  });

  // Choosing a file only previews it. The text waits here for Import or Cancel.
  let pendingImport = null;
  let importRun = 0; // a slow read of an earlier file must not replace a later one

  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function closeImportPreview() {
    importRun++;
    pendingImport = null;
    $('importPreview').hidden = true;
  }

  /** Counts only: nothing from inside the records is ever shown. */
  function showImportPreview(fileName, { added, merged, skipped, outcomesAdded, outcomesSkipped }) {
    const misses = count(added + merged + skipped, 'miss', 'misses');
    const results = count(outcomesAdded + outcomesSkipped, 'result', 'results');
    $('importSummary').textContent = `${fileName} has ${misses} and ${results}. Nothing has been changed yet.`;
    $('importCounts').replaceChildren(...[
      `${count(added, 'miss', 'misses')} to add`,
      `${count(merged, 'miss', 'misses')} to merge with a matching one`,
      `${count(outcomesAdded, 'result', 'results')} to add`,
      `${count(skipped + outcomesSkipped, 'record', 'records')} to skip (already saved or not usable)`
    ].map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
    $('importPreview').hidden = false;
    $('importTitle').focus();
    $('importPreview').scrollIntoView({ block: 'nearest' }); // the buttons too
  }

  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = ''; // so the same file can be chosen again
    closeImportPreview();
    $('dataMsg').textContent = '';
    const run = importRun;
    try {
      const text = await file.text();
      const counts = await Store.previewImport(text);
      if (run !== importRun) return;
      pendingImport = text;
      showImportPreview(file.name, counts);
    } catch (err) {
      if (run !== importRun) return;
      $('dataMsg').textContent = `Can't import this file: ${err.message} Nothing was changed. ` +
        'Choose Import JSON again and pick a file saved with Export JSON.';
    }
  });

  $('importCancel').addEventListener('click', () => {
    closeImportPreview();
    $('dataMsg').textContent = 'Import canceled. Nothing was changed.';
    $('importBtn').focus();
  });

  $('importConfirm').addEventListener('click', async () => {
    const text = pendingImport;
    if (text === null) return;
    closeImportPreview();
    $('importBtn').focus();
    try {
      const { added, merged, skipped, outcomesAdded } = await Store.importJson(text);
      $('dataMsg').textContent = `Imported ${count(added, 'miss', 'misses')} and ${
        count(outcomesAdded, 'result', 'results')}${
        merged ? `, merged ${merged}` : ''
      }${skipped ? `, skipped ${skipped}` : ''}.`;
      await load();
    } catch (err) {
      $('dataMsg').textContent = `Import failed: ${err.message}`;
    }
  });

  $('clear').addEventListener('click', async () => {
    if (!confirm('Delete everything? Every record, the answer log, daily copies, settings and your agreement are removed. This cannot be undone — export first.')) return;
    closeImportPreview(); // its counts no longer hold
    await Store.clearAll();
    readingNotice = false;
    $('dataMsg').textContent = 'All data deleted.';
    await load();
    showMessage('Everything deleted.');
    $('consentTitle').focus();
  });

  // Pages other than Udemy don't get the content script anymore (narrower
  // host permissions), so offer a one-click, one-tab injection instead. Not
  // every restricted URL can be told apart in advance (chrome://, the Web
  // Store, PDF viewer…) — chrome.scripting.executeScript just fails on those,
  // caught below.
  const RESTRICTED_URL_RE = /^(chrome|chrome-extension|edge|about|devtools):/i;

  // Sites the content script already runs on natively (see manifest.json's
  // content_scripts.matches) — the "enable logging here" bar exists only to
  // cover everything ELSE, so it must recognize every host that's already
  // covered, not just Udemy.
  const SUPPORTED_HOSTS = [
    (h) => /(^|\.)udemy\.com$/i.test(h),
    (h) => /(^|\.)tutorialsdojo\.com$/i.test(h)
  ];

  async function checkActiveTab() {
    const bar = $('notUdemyBar');
    bar.hidden = true;
    $('notUdemyMsg').textContent = '';
    if (consent !== 'agreed') return;
    // The mock harness's chrome object has no tabs.query — feature-detect so
    // the popup still loads clean under it, bar just never appears.
    if (!(globalThis.chrome && chrome.tabs && chrome.tabs.query)) return;
    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (e) {
      return;
    }
    if (!tab || !tab.url || RESTRICTED_URL_RE.test(tab.url)) return;
    let host = '';
    try {
      host = new URL(tab.url).hostname;
    } catch (e) {
      return;
    }
    if (SUPPORTED_HOSTS.some((test) => test(host))) return;

    activeTabId = tab.id;
    bar.hidden = false;
  }

  $('enableHere').addEventListener('click', async () => {
    $('notUdemyMsg').textContent = '';
    try {
      await chrome.scripting.executeScript({
        target: { tabId: activeTabId, allFrames: true },
        files: [
          'src/lib/store.js',
          'src/lib/taxonomy.js',
          'src/lib/theme.js',
          'src/content/adapters.js',
          'src/content/outcomes.js',
          'src/content/tagger.js'
        ]
      });
      $('notUdemyBar').hidden = true;
    } catch (e) {
      $('notUdemyMsg').textContent = "Couldn't enable here — try a regular webpage tab.";
    }
  });

  async function choose(yes) {
    await Store.setConsent(yes);
    readingNotice = false;
    await load();
    $('savingText').focus();
    if (yes) checkActiveTab();
  }
  $('agree').addEventListener('click', () => choose(true));
  $('notNow').addEventListener('click', () => choose(false));
  $('savingBtn').addEventListener('click', () => {
    if (consent === 'agreed') return choose(false);
    readingNotice = true;
    renderConsent();
    $('consentTitle').focus();
  });
  Store.onConsentChange((state) => {
    if (state !== consent) load();
  });

  load().then(checkActiveTab);
})();
