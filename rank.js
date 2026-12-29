// Pure ranking helper copied from src/lib/store.js at 21cf018 (MIT).
function weakAreas(misses) {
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
}
