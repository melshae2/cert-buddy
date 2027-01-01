# Cert Buddy

<img src="icons/icon128.png" alt="Cert Buddy mascot" width="96" align="right">

A Chrome extension that tracks the practice-exam questions you miss, captured
automatically while you take the exam, then shows you which topics are costing
you points. No account, no server: everything stays in your browser.

I built it while preparing for the **AWS Certified Solutions Architect –
Professional (SAP-C02)** exam, which I passed in October 2026. It tracked about
570 practice questions across Tutorials Dojo and Udemy, saved a one-line "why I
missed it" note on almost every miss, and turned a score like 52/75 into a
short list of topics to fix.

| Quick mode: misses are captured silently | Deep mode: rate your confidence before the reveal |
| --- | --- |
| ![A missed question with the "captured" pill](docs/screenshots/quick.png) | ![The "how sure?" prompt shown before the answer is revealed](docs/screenshots/gate.png) |

| Dashboard | Insights |
| --- | --- |
| ![Popup dashboard with debrief, focus topics, and weak areas](docs/screenshots/dashboard.png) | ![Insights view with confidence calibration and accuracy by topic](docs/screenshots/insights.png) |

## What it does

Nothing is saved until you agree. The popup and dashboard ask once, with **I
agree** and **Not now**. People updating from an earlier version are asked too,
and their saved records are left as they are.

- **Captures every miss automatically.** When the practice site reveals an
  answer, Cert Buddy saves the question, your answer, the correct answer, the
  AWS topics involved, the phrase the question turns on ("MOST cost-effective",
  "LEAST operational overhead"), the question number, and how long you spent on
  it. Multi-select questions get partial credit (1/2).
- **Two capture modes**, switched from the popup header:

  | Mode | Default behavior | Confidence prompt | After a miss |
  | --- | --- | --- | --- |
  | **Quick** (default) | No interruption. | Optional pre-check rating; see shortcuts. | Temporary pill opens the why prompt. |
  | **Deep** | Pauses supported checks before reveal. | Pick a confidence level; optional 1–10 rating or skip. | Prompts for a reason. |
- **Turns misses into a study plan.** After a set, the popup groups your misses
  by topic, ranks your weak areas, lists facts you marked to memorize, and
  flags questions you keep missing. On a retake, **✓ got it right** cools that
  topic; missing it again flags a regression.
- **Shows whether your confidence is calibrated.** The full-tab view (⤢)
  compares how sure you said you were with how often you were actually right,
  shows accuracy by topic, and marks topics where your correct answers were
  mostly memorized rather than understood. **Show as table** switches the
  confidence and session charts to tables.
- **New to the dashboard terms?** The [glossary](docs/glossary.md) explains
  weak areas, confidence calibration, untagged misses, and stubborn
  questions, with the exact ranking rules and a worked example.

## Install

Cert Buddy isn't on the Chrome Web Store yet, so you load it directly:

1. Download this repo: **Code → Download ZIP** and unzip it, or run
   `git clone https://github.com/melshae2/cert-buddy.git`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked**, and select the folder.
3. Pin the extension, click it, and read the notice. **I agree** turns saving
   on.
4. Open a practice exam.

After updating the code, click ⟳ on the extension's card and reload the exam
tab.

## Supported sites

| Site | Status |
| --- | --- |
| Tutorials Dojo practice exams (`portal.tutorialsdojo.com`) | Fully supported. This is where I used it most. |
| Udemy practice tests | Misses and results are captured. Question numbers usually aren't, and Deep mode's before-the-reveal prompt isn't verified on Udemy yet, so there it falls back to asking after the reveal. |
| Other sites | Open the popup and click **Enable logging on this page** to try a generic extractor. Results vary. |

## Using it

**During a set.** Answer questions as usual. In Quick mode that's all you have
to do. Keyboard shortcuts:

| Key | Does |
| --- | --- |
| `1`–`9`, `0` | Before checking your answer (Quick mode): log confidence 1–10 |
| `N` | While the "captured" pill shows: write why you missed it |
| `⌥M` / `Alt+M` | Open the full capture panel: edit answers and topics, pick a reason, add a fact to memorize |

**After a set.** Open the popup. Misses logged within 90 minutes of each other
form a session, and the debrief card shows that session clustered by topic
with your notes underneath. Review cluster by cluster, not question by
question. The tabs below hold your weak areas, a searchable list of every
record, and your data. In **Weak areas**, select a topic, or a reason under
**Why you miss them**, to see only those questions in **Recent**.

Select **Why here?** beside a topic to see what puts it in its place: the total
misses, the questions missed more than once, and ties. Getting a question right
later does not change this order, which counts every miss. It lowers the topic
in **Study next**, and the explanation shows by how much.

In the full-tab dashboard, **Confident mistakes** lists the questions you got
wrong although you rated your confidence 8 or higher, newest first. Choose
another rating to see more or fewer. **Open saved miss** shows the question in
**Recent**. Wrong answers without a 1-10 rating are left out, and the card says
how many.

In **Weak areas**, open **Where time went** to see the median answer time and
number of samples for each topic, slowest first. It uses your saved questions,
one time per question, and a question with several topics counts toward each.
Questions with no recorded time are left out and counted below the table.

**Older matches.** **Recent** shows how many matches are visible and how many there are in total. It starts with up to 200 matches. If there are more, select **Load more** to add up to 200 at a time until you reach the one you need. For example, with 205 matches, selecting **Load more** once shows the last five. Changing the search or topic resets the list to the first 200 matches.

## Your data

- Everything is stored in `chrome.storage.local` in your browser. There is no
  account, no server, and no analytics, and the extension makes no network
  requests.
- **What is saved:** practice questions, your answers and the correct ones,
  results, confidence ratings, time taken, page addresses, topics, your notes,
  your settings and your choice about saving.
- **Before you agree**, or after **Not now**, the only thing stored is that
  choice. No records, answer log, daily copies or timing, and no capture
  prompts. A practice page shows just the badge, which opens the notice. You
  can still export and delete.
- **Turning saving off:** use **Turn off saving** at the top of the popup or
  dashboard. Capture stops at once. What is already saved stays until you
  delete it.
- **Deleting one record** removes it from the list, the answer log, the daily
  copies and future exports. Files you already exported are not changed. If
  another record has the same question, it keeps all its data, and the
  answer-log entry they share stays until the last one is deleted.
- **Undo** lasts 8 seconds, while the window stays open. It overwrites nothing
  saved since. If you missed the same question again in that time, you get one
  record: newer values win, and attempts, notes and facts from both are kept.
  There is no Undo while saving is off, because Undo saves.
- **Delete everything** (Data tab) empties the extension's storage, including
  your agreement.
- **Permissions:** `storage` to save records; host access to `udemy.com` and
  `tutorialsdojo.com` to run on those sites; `activeTab` and `scripting` only
  when you click "Enable logging on this page" somewhere else.
- **Export is your backup.** Uninstalling the extension or clearing browser
  data deletes everything. Export JSON from the **Data** tab; the popup reminds
  you after 10 unexported misses and then every 14 days. A daily snapshot
  inside storage guards against corruption, not deletion (there is no restore
  button for it yet). **Import JSON** first shows how many records a backup
  would add, merge or skip; nothing changes until you confirm.
- **Storage space:** the top of the **Data** tab shows how much local storage
  is used. From 90% it says "Storage is nearly full", and at 100% "Storage is
  full", which means new records may not be saved. The percentage is missing
  when the browser does not report its storage limit, and the line says "Local
  storage usage unavailable" when usage cannot be measured. **Export JSON**
  still works in both cases. An export does not free space by itself; to do
  that, delete records you no longer need.
- **Study summary:** the **Data** tab also exports a CSV with topic labels,
  unique missed-question counts and total missed attempts. Unknown or untagged
  questions share a single bucket; questions tagged with multiple topics count
  once per topic. The CSV excludes individual questions, answers, notes, URLs
  and identifiers. It is not a restorable backup and does not reset the JSON
  export reminder.
- **Before sharing a backup:** JSON may include question text, your answers,
  correct answers, page URLs and personal notes. Inspect it and redact private
  content first; keep restricted exam material private. For aggregate analysis,
  use the topic-only CSV instead. It contains topic labels and counts, and
  cannot restore a backup.
- **AI analysis:** After reviewing and redacting a JSON backup, you can ask an
  AI assistant which topics, question types, or confidence levels are costing
  you points. That's how I reviewed my sets.

## Known limitations

- **The topic list is primarily for AWS SAP-C02**, with small topic packs
  for Azure networking (Virtual Network, VNet Peering, and Network Security
  Group) and Kubernetes troubleshooting (pod scheduling, readiness probes,
  and crash loops). All exams still share one taxonomy; these packs are not
  full Azure or Kubernetes exam support. On other exams, misses, notes, and
  confidence still record, but automatic topic tagging may miss them. In
  Weak areas, select **Review untagged questions** to see them in Recent.
- **It depends on each site's page structure.** A site redesign can break
  capture until the extractor in `src/content/adapters.js` is updated.
- Tested in Chrome. Other Chromium browsers (Edge, Brave) should work but
  haven't been tested.

## How it works

- **Per-site extractors** (`src/content/adapters.js`) read questions and
  answers from stable page hooks rather than generated class names. They only
  read *visible* elements, because both sites keep earlier questions hidden in
  the page.
- **Outcome detection** (`src/content/outcomes.js`) watches the page for the
  site's correct/incorrect result appearing, so nothing depends on you
  clicking a button.
- **Fingerprinting** (`src/lib/store.js`) identifies a question by its
  normalized text, so retaking a question merges into one record with a
  history of attempts instead of creating duplicates.

The commit history doubles as a changelog: each version's commit message
explains what changed and why.

## Development

There's no build step. To run the tests, serve the repo root:

```bash
python3 -m http.server 8642
```

Then open `http://localhost:8642/tests/test.html` for the pure-function suite,
or the fixture pages under `tests/harness/` to drive the content scripts
against mock Tutorials Dojo and Udemy pages (see `tests/harness/README.md`).
`tests/test.html` also opens directly in the browser, without a server.

| Path | Job |
| --- | --- |
| `manifest.json` | Manifest V3; runs on Udemy and Tutorials Dojo |
| `src/background.js` | Service worker that makes tabs save one at a time |
| `src/lib/store.js` | Storage, fingerprinting, sessions, rankings, backups |
| `src/lib/taxonomy.js` | Topics and aliases, auto-tagger, reasons, discriminators |
| `src/lib/theme.js` | Shared design tokens for the in-page UI |
| `src/content/adapters.js` | Per-site question and answer extraction |
| `src/content/outcomes.js` | Outcome detection, capture modes, confidence prompts |
| `src/content/tagger.js` | Launcher and ⌥M capture panel |
| `src/popup/` | Dashboard and insights view |
| `tests/` | Pure-function tests and the browser harness |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). One firm rule: never submit real exam
or practice-provider questions; make up your own.

## License

[MIT](LICENSE)
