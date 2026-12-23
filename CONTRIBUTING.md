# Contributing to Cert Buddy

## The one firm rule

**Never submit real exam or practice-provider questions.** No question text,
answers or explanations from AWS, Tutorials Dojo, Udemy or anyone else: not in
code, tests, fixtures, issues, pull requests or screenshots. Make up your own,
like the ones in `tests/harness/`. Do not paste HTML saved from a provider's
page without replacing every word of their content, and do not attach your
Cert Buddy JSON export, which contains the questions you captured.

## Load the extension

1. Clone the repo (or your fork).
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load
   unpacked** and select the folder.
3. After changing code, click the reload button on the extension's card, then
   reload the exam tab.

There is no build step and there are no dependencies.

## Run the tests

From the repo root:

```bash
python3 -m http.server 8642
```

- `http://localhost:8642/tests/test.html`: tests for the pure functions and
  the store, including a seeded random test of save sequences. The page shows
  the pass count. It also opens directly as a file.
- `http://localhost:8642/tests/harness/popup-tests.html`: tests for past popup
  and capture fixes. It shows the pass count too.
- `http://localhost:8642/tests/harness/td.html`: click **Run adapter
  assertions** for the Tutorials Dojo extractor checks.
- The other pages in `tests/harness/` are manual checks. Read
  [tests/harness/README.md](tests/harness/README.md) first, especially the part
  about browser caching.

When you fix a bug, add a test that fails without the fix.

In your pull request, say which of these you ran and whether you tried the
change on the real site.

## Code layout

| Path | Job |
| --- | --- |
| `manifest.json` | Permissions and the sites the content scripts run on |
| `src/content/adapters.js` | Reads the question and answers from each site |
| `src/content/outcomes.js` | Notices correct/incorrect results, capture modes, prompts |
| `src/content/tagger.js` | Launcher badge and the Alt+M capture panel |
| `src/background.js` | Makes tabs and the popup save one at a time |
| `src/lib/store.js` | Storage, fingerprints, sessions, rankings, backups |
| `src/lib/taxonomy.js` | Topics, aliases, auto-tagger, reasons |
| `src/lib/theme.js` | Shared colors for the in-page UI |
| `src/popup/` | Popup and full-tab dashboard |
| `tests/` | Tests and the browser harness |

Open an issue before a large change.

## Add a practice site

A new adapter alone is not enough. Check each of these:

1. **`src/content/adapters.js`**: copy `templateAdapter` under a new name, set
   `enabled: true`, make `match()` check the site's hostname, and add it to the
   `ADAPTERS` list *before* `genericAdapter`. `extract()` returns the question,
   your answer and the correct answer; `udemyAdapter` also fills the
   `yourAnswers` and `correctAnswers` lists, which partial credit uses. Read
   only visible elements. If the site keeps other questions hidden in the page,
   set `noGenericBackfill: true`.
2. **`manifest.json`**: add the site to `content_scripts.matches`. This widens
   what the extension can access, so say so in your pull request.
3. **`src/popup/popup.js`**: add the hostname to `SUPPORTED_HOSTS`.
4. **`src/content/outcomes.js`**: automatic capture works when the site inserts
   a short new element starting with "Correct answer" or "Incorrect answer"
   (`BANNER_RE`). Sites that only show a hidden box need their own handling,
   like the `wpProQuiz` path for Tutorials Dojo.
5. **Deep mode** (optional): add the site's check or submit button to
   `DEFAULT_PRE_SUBMIT_SELECTORS` in `outcomes.js`.
6. **`tests/harness/`**: add a mock page with made-up questions. `localhost`
   will not pass your hostname check; see how `td.html` sets
   `__certBuddyForceTutorialsDojo` and how `exam.html` overrides `match()`.
7. Update the supported sites table in `README.md`.

## Add a certification

1. **`src/lib/taxonomy.js`**: add entries to `TOPICS` as
   `[id, label, category, [aliases]]`. Aliases are matched as whole words. All
   exams currently share one list, so avoid aliases that are everyday words or
   that mean something else in another exam.
2. A new category also needs a name in `CATEGORY_LABELS` and a `--cat-<id>`
   color in `src/popup/popup.css`. The `concept` category is scored more
   strictly than the others (see `detectWeighted`).
3. **`src/content/adapters.js`**: check that `detectExam` recognizes the exam
   code, and add the course name to `EXAM_NAMES`.
4. **`tests/test.html`**: add assertions for the new detection, using made-up
   sentences.
