(() => {
  const search = document.getElementById('manual-search');
  const count = document.getElementById('manual-count');
  const entries = [...document.querySelectorAll('.manual-index a')].map((link) => {
    const section = document.getElementById(link.hash.slice(1));
    return { link, section, text: (link.textContent + ' ' + section.textContent).toLowerCase() };
  });
  function filter() {
    const query = search.value.toLowerCase().trim();
    let matches = 0;
    for (const { link, section, text } of entries) {
      const show = query.split(/\s+/).every((word) => text.includes(word));
      link.hidden = section.hidden = !show;
      if (show) matches++;
    }
    count.textContent = query ? (matches ? matches + ' matching ' + (matches === 1 ? 'topic' : 'topics') : 'No matching topics. Try a shorter search.') : '';
  }
  search.hidden = false;
  search.labels[0].hidden = false;
  search.addEventListener('input', filter);
  window.JobBudget.getJson('/status')
    .then(({ body }) => {
      if (body?.build) window.JobBudget.setBuild(body.build);
    })
    .catch(() => {});
})();
