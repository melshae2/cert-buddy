const app = document.querySelector("#app");
const dialog = document.querySelector("dialog");
const icon = (name) => {
  const paths = {
    reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
    chart: "M4 20v-6m8 6V4m8 16V9",
    book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
    capture: "M3 5h18v15H3zM3 14h5l2 3h4l2-3h5",
    arrow: "M4 12h16m-6-6 6 6-6 6",
    check: "M4 12l5 5L20 6",
  };
  return (
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    paths[name] +
    '"/></svg>'
  );
};
function record(i, answer, confidence) {
  const [topic, prompt, options, key, why, tip] = questions[i];
  return {
    i,
    topic,
    prompt,
    options,
    key,
    why,
    tip,
    answer,
    confidence,
    correct: answer === key,
    topics: [topic],
  };
}
const example = [100, 80, 80, 60, 100, 80, 60, 100, 80, 60].map((c, i) => {
  const key = questions[i][3];
  return record(i, [0, 1, 4, 9].includes(i) ? (key + 1) % 3 : key, c);
});
let results = [],
  page = "practice",
  choice = null,
  confidence = null,
  revealed = false;
const pct = (n) => Math.round(n) + "%";
const correctCount = (rows) => rows.filter((r) => r.correct).length;
function stats(rows) {
  const correct = correctCount(rows);
  const misses = rows.filter((r) => !r.correct);
  const accuracy = rows.length ? (100 * correct) / rows.length : 0;
  const avg =
    rows.reduce((sum, r) => sum + r.confidence, 0) / (rows.length || 1);
  return { correct, misses, accuracy, avg };
}
function score(rows) {
  const { accuracy, correct, misses } = stats(rows);
  return `<div class="score"><div class="ring" style="--value:${pct(accuracy)}"><b>${rows.length ? pct(accuracy) : "—"}</b></div>
    <div><strong>${correct} of ${rows.length} correct</strong><p>${rows.length ? misses.length + " missed" : "Answer to see your score"}</p></div></div>`;
}
function captures(rows) {
  const { misses } = stats(rows);
  return `<section class="captures"><h3>${icon("capture")} Captured misses <small>${misses.length}</small></h3>
  ${
    misses.length
      ? misses
          .slice()
          .reverse()
          .map(
            (r) =>
              `<details><summary>Q${r.i + 1} · ${r.topic} <span>${r.confidence}% sure</span></summary><p>${r.prompt}</p><p>Your answer · ${r.options[r.answer]}</p><strong>Correct · ${r.options[r.key]}</strong><p>${r.why}</p></details>`,
          )
          .join("")
      : `<p>${rows.length ? "No misses so far. " : ""}Missed questions appear here automatically with your confidence rating.</p>`
  }</section>`;
}
const button = (id, label, cls = "") =>
  `<button class="${cls}" data-action="${id}">${label}</button>`;
function practice() {
  const i = results.length - Number(revealed);
  const [topic, prompt, options, key, why] = questions[i];
  const hit = choice === key;
  return `<div class="row intro"><div><h1>Cloud practice</h1><p>Try a simulated question, then see what to study next.</p></div>
  ${button("example", icon("chart") + " Explore sample dashboard " + icon("arrow"), "sample")}</div>
  <div class="grid">
  <section class="card quiz">
    <div class="row meta"><strong>Question ${i + 1} of ${questions.length}</strong><span class="tag ${topic}">${topic}</span></div>
    <div class="track">${questions.map((_, j) => `<i class="${results[j] ? (results[j].correct ? "green" : "red") : i === j ? "blue" : ""}"></i>`).join("")}</div>
    <h2>${prompt}</h2>
    <div class="answers" role="group" aria-label="Answer choices">${options.map((o, j) => `<button data-answer="${j}" aria-pressed="${choice === j}" ${revealed ? "disabled" : ""} class="${revealed ? (j === key ? "right" : j === choice ? "wrong" : "") : ""}"><b>${"ABC"[j]}</b>${o}${revealed && j === key ? icon("check") : ""}</button>`).join("")}</div>
    ${
      revealed
        ? `<div role="status" class="feedback ${hit ? "right" : "wrong"}"><strong>${hit ? "Correct" : "Miss captured"} · ${confidence}% confident</strong><p>${why}</p></div>
    <div class="row actions">${i < questions.length - 1 ? button("dashboard", "See results") + button("next", "Next question " + icon("arrow"), "primary") : button("dashboard", "View final results " + icon("arrow"), "primary")}</div>`
        : `<div class="confidence"><h3>How sure are you?</h3><div class="levels" role="group" aria-label="Confidence">${[20, 40, 60, 80, 100].map((n) => `<button data-level="${n}" aria-pressed="${confidence === n}">${n}%</button>`).join("")}</div><div class="row hints"><span>Guessing</span><span>Certain</span></div></div>
    <button class="primary submit" data-action="check" ${choice === null || !confidence ? "disabled" : ""}>Check answer ${icon("arrow")}</button>`
    }
  </section>
  <aside><section class="card session"><h2>Your session</h2>${score(results)}${captures(results)}</section>
  ${results.length ? focusCard(results) : `<section class="cloud"><img src="cloud.svg" alt=""><h3>Confidence matters</h3><p>A confident miss can reveal a blind spot. Rate yourself before checking the answer.</p></section>`}</aside></div>`;
}
function focusCard(rows) {
  const { misses } = stats(rows);
  const top = weakAreas(misses)[0];
  const target = top
    ? misses
        .filter((r) => r.topic === top.topic)
        .sort((a, b) => b.confidence - a.confidence)[0]
    : rows.slice().sort((a, b) => a.confidence - b.confidence)[0];
  return `<section class="focus"><div class="eyebrow">${top ? "Study next" : "Reinforce next"}</div><h2>${target.topic}</h2>
    <p>${top ? top.weight + " missed here · Q" + (target.i + 1) + " at " + target.confidence + "% confidence." : "All correct. Revisit a lowest-confidence answer (Q" + (target.i + 1) + ")."} ${target.tip}</p></section>`;
}
function dashboard(sample) {
  const rows = sample ? example : results;
  const { accuracy, avg } = stats(rows);
  const topics = [...new Set(rows.map((r) => r.topic))].sort();
  const delta = Math.round(avg - accuracy);
  const done = results.length === questions.length;
  return `<div class="row intro"><div><h1>${sample ? "Sample dashboard" : "Your dashboard"}</h1><p>${sample ? "Fictional results · Your practice session stays separate." : rows.length + " of " + questions.length + " questions answered in this tab."}</p></div>
  <div class="switch">${!sample && rows.length ? button("example", "Sample dashboard", "sample") : ""}${button(sample && done ? "dashboard" : done ? "reset" : "practice", sample && done ? "Your results" : done ? "Start again" : results.length ? "Continue practice" : "Try a question", "primary")}</div></div>
  ${
    !rows.length
      ? `<section class="card"><h2>No answers yet</h2><p>Check your first answer to see your results, or explore a fictional session.</p>${button("example", "Explore sample dashboard", "sample")}</section>`
      : `<div class="grid dash"><div class="stack"><section class="card"><h2>Topic breakdown</h2><p>Correct answers by topic</p>
    ${topics
      .map((t) => {
        const set = rows.filter((r) => r.topic === t),
          c = correctCount(set);
        return `<div class="topic"><div class="row"><strong>${t}</strong><span>${c}/${set.length} · ${pct((100 * c) / set.length)}</span></div><div class="bar"><i class="${t}" style="width:${pct((100 * c) / set.length)}"></i></div></div>`;
      })
      .join("")}</section>
    <section class="card calibration"><h2>Confidence calibration</h2>
    ${[
      ["Average confidence", avg, "blue"],
      ["Actual accuracy", accuracy, "green"],
    ]
      .map(
        ([label, n, color]) =>
          `<div class="topic"><div class="row">${label}<strong>${pct(n)}</strong></div><div class="bar"><i class="${color}" style="width:${pct(n)}"></i></div></div>`,
      )
      .join("")}
    <p>${delta ? "Confidence was " + Math.abs(delta) + " percentage point" + (Math.abs(delta) === 1 ? "" : "s") + (delta > 0 ? " above" : " below") + " accuracy." : "Confidence matched accuracy."} ${rows.length < 5 ? "A few more answers will make this comparison more useful." : "Based on these answers only."}</p></section></div>
    <aside>${focusCard(rows)}<section class="card"><h2>${sample ? "Sample session" : "Your session"}</h2>${score(rows)}${captures(rows)}</section></aside></div>`
  }`;
}
function render() {
  app.innerHTML =
    `<div class="row tabs"><div>${button("practice", icon("book") + " Practice", page === "practice" ? "active" : "")}${button("dashboard", icon("chart") + " Dashboard", page !== "practice" ? "active" : "")}</div>${button("reset", icon("reset") + " Reset")}</div>` +
    (page === "practice" ? practice() : dashboard(page === "example"));
  const heading = app.querySelector(
    revealed && page === "practice" ? ".feedback" : "h1",
  );
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  if (page === "practice" && revealed)
    app.querySelector(".actions").scrollIntoView({ block: "nearest" });
  else window.scrollTo(0, 0);
}
app.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  const { answer, level, action } = b.dataset;
  if (answer !== undefined || level !== undefined) {
    if (revealed) return;
    if (answer !== undefined) choice = Number(answer);
    else confidence = Number(level);
    b.parentElement
      .querySelectorAll("button")
      .forEach((el) => el.setAttribute("aria-pressed", String(el === b)));
    app.querySelector(".submit").disabled = choice === null || !confidence;
    return;
  }
  if (action === "reset") return dialog.showModal();
  if (action === "check") {
    if (revealed || choice === null || !confidence) return;
    results.push(record(results.length, choice, confidence));
    revealed = true;
  } else if (action === "practice" || action === "next") {
    if (
      revealed &&
      (page !== "practice" || action === "next") &&
      results.length < questions.length
    ) {
      revealed = false;
      choice = confidence = null;
    }
    page = "practice";
  } else page = action;
  render();
});
dialog.addEventListener("close", () => {
  if (dialog.returnValue !== "reset") return;
  dialog.returnValue = "";
  results = [];
  page = "practice";
  choice = confidence = null;
  revealed = false;
  render();
});
render();
