function wireUdemyAssertions(question, expectedAnswers) {
  const output = document.getElementById('assertionResults');
  document.getElementById('btnAssertions').addEventListener('click', () => {
    let results;
    try {
      const data = window.CertBuddyAdapters.extract();
      const { yours, correct } = expectedAnswers();
      results = [
        ['Udemy adapter selected', data.adapter === 'udemy'],
        ['Question contains only the expected stem', data.question === question],
        ['Selected answers match', JSON.stringify(data.yourAnswers) === JSON.stringify(yours)],
        ['Correct answers match', JSON.stringify(data.correctAnswers) === JSON.stringify(correct)]
      ];
    } catch (error) {
      results = [[`Extraction threw: ${error.message}`, false]];
    }
    const passed = results.filter(([, ok]) => ok).length;
    output.textContent = `${passed} pass / ${results.length - passed} fail\n` +
      results.map(([label, ok]) => `${ok ? 'PASS' : 'FAIL'} ${label}`).join('\n');
  });
}
