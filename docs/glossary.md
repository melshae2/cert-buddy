# Dashboard glossary

What the dashboard's terms mean, and the exact rules behind them. Every rule
below is traced from the code (`Store.weakAreas` / `Store.isUntagged` /
`Store.focusTopics` in `src/lib/store.js`, and `isStubborn` /
`renderCalibrationCard` in `src/popup/popup.js`), and the worked example at
the end uses invented records only.

## Weak areas (weak topics)

The **Weak areas** list ranks topics by how many misses they have cost you in
total. For each saved question, its *weight* is the number of times you have
missed it (the length of its `attempts` list). A topic's score is the sum of
the weights of every question tagged with it, so:

- one question missed three times (weight 3) outranks two questions missed
  once each (weight 2) — repeats count more than one-offs;
- a question with several topics adds its full weight to **each** of them;
- ties are broken alphabetically by topic;
- the list shows the top 6 topics, with a "show all" button for the rest.
  The number on each bar is the topic's total weight, and when repeats are
  involved the bar also spells out "N questions, M misses".

Weak areas never forget: there is no recency decay and getting a question
right later does not subtract anything. That is what the **focus topics** in
the "what to do next" card are for — those weight each miss by recency
(14-day half-life), subtract later "got it right" events with the same decay,
and floor each question's contribution at 0. A topic can top Weak areas
because of last month's misses while no longer appearing in focus topics.

## Confidence calibration

The **Confidence calibration** card (full-tab view) compares how sure you
said you were with how often you were actually right. It needs at least 5
outcomes with a confidence rating before it shows anything. For each
confidence level you have used, it shows the percentage of those outcomes
that were correct (rounded to a whole percent) and the sample size `n`:

| You said | Label | Expected accuracy |
| --- | --- | --- |
| `knew` | Knew it | ~95% |
| `memorized` | Memorized | ~95% |
| `intuition` | Intuition | ~85% |
| `narrowed` | Between two | ~60% |
| `guessed` | Guessed | ~30% |
| `didnt-know` | Didn't know | ~25% |
| `slip` | Silly mistake | ~25% |

The expected column is not drawn on the chart; it is only used for the
one-line takeaway, which names the level whose actual accuracy is furthest
from its expected value. Two levels read 0% by construction: "Didn't know"
and "Silly mistake" can only be picked after a wrong answer, so treat their
bars as a count of those picks, not as miscalibration. The useful signal is
at the top: if "Knew it" is landing at 70%, your self-assessment — not just
your knowledge — needs work.

## Untagged misses

A miss is **untagged** when it has no topic at all: the topic list is
missing, empty, or contains only blank entries. Untagged misses cannot be
ranked, so they are left out of Weak areas entirely — but they are not
hidden. When any exist, Weak areas shows a **Review untagged questions (N)**
button that filters the Recent list to just those records, so you can tag
them (Alt+M) and get them into the ranking. They are also counted separately
under **Where time went**, since a question with no topic cannot contribute
to any topic's median time.

## Stubborn questions

A question is **stubborn** when you have missed it **3 or more times** and
have not got it right since the last miss. Getting it right after the latest
miss graduates it immediately — with one exception: if the question is
flagged `memorized`, a right answer does not graduate it, because recognising
the answer is not proof you would get a fresh version right. It stays
stubborn until that flag is cleared by a real miss or a manual edit. Up to
three stubborn questions are listed in the "what to do next" card; the
advice there is to change *how* you study them, not just how often.

## Worked example (invented records)

Four made-up saved questions:

| Record | Topics | Misses (`attempts`) | Rights |
| --- | --- | --- | --- |
| A | networking | 3 | none |
| B | networking | 1 | none |
| C | storage | 2 | 1, after the last miss |
| D | *(none)* | 1 | none |

- **Weak areas:** networking scores 3 + 1 = **4** (2 questions, 4 misses);
  storage scores **2**. Networking ranks first, and D appears in neither —
  it is untagged, so the list instead offers "Review untagged questions
  (1)".
- **Stubborn:** A qualifies (3 misses, no right since). C does not — only 2
  misses, and its right answer postdates the last miss anyway. If A were
  flagged `memorized`, even a right answer tomorrow would leave it stubborn.
- **Calibration:** suppose 10 outcomes were rated "Knew it" and 7 were
  correct (70%, against ~95% expected — a 25-point gap), while 10 "Guessed"
  outcomes had 3 correct (30%, exactly the ~30% expected). The takeaway
  names "Knew it" as the biggest gap: `expected ~95%+ correct, actual 70%
  (n=10)`.

You can reproduce the ranking half of this example against the real code by
loading `src/lib/store.js` and calling `Store.weakAreas` /
`Store.isUntagged` with records shaped like the table above; the pure
functions need no browser storage.
