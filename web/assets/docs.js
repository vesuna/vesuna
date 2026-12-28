(() => {
  const choice = document.getElementById('package-choice');
  const install = document.getElementById('package-install');
  const check = document.getElementById('package-test');
  const sample = document.getElementById('package-example');
  const first = document.getElementById('package-first');
  const templates = [install, check, sample, first].map((node) => node.textContent);
  const projects = {
    langchain: ['Invoice status', 'Look up an invoice before sending a reminder.'],
    'openai-agents': ['Support triage', 'Route a ticket to billing or technical support.'],
    'vercel-ai': ['Delivery quotes', 'Compare standard and express delivery for a parcel.'],
  };
  const requested = new URLSearchParams(location.search).get('sdk');
  if (Object.hasOwn(projects, requested)) choice.value = 'vesuna-' + requested;
  const clone = document.getElementById('project-run').textContent;
  function selectPackage() {
    const name = choice.value;
    const slug = name.slice('vesuna-'.length);
    const [title, description] = projects[slug];
    document.getElementById('project-title').textContent = title;
    document.getElementById('project-desc').textContent = description;
    document.getElementById('project-run').textContent = clone.replace('example:langchain', 'example:' + slug);
    document.getElementById('project-raise').textContent = 'npm run example:' + slug + ' -- --raise';
    document.getElementById('project-source').href = 'https://github.com/vesuna/vesuna/tree/main/examples/' + slug;
    [install, check, sample, first].forEach((node, index) => {
      node.textContent = templates[index]
        .replaceAll('vesuna-langchain', name)
        .replace('const tools = [lookup];', name === 'vesuna-vercel-ai' ? 'const tools = { lookup };' : 'const tools = [lookup];');
    });
  }
  choice.addEventListener('change', () => {
    selectPackage();
    const url = new URL(location.href);
    url.searchParams.set('sdk', choice.value.slice('vesuna-'.length));
    url.hash = 'frameworks';
    history.replaceState(null, '', url);
  });
  selectPackage();
  const search = document.getElementById('manual-search');
  const count = document.getElementById('manual-count');
  const entries = [...document.querySelectorAll('.manual-index a')].map((link) => {
    const section = document.getElementById(link.hash.slice(1));
    return { link, section, text: (link.textContent + ' ' + section.textContent).toLowerCase() };
  });
  const clear = document.getElementById('manual-clear');
  function filter() {
    const query = search.value.toLowerCase().trim();
    clear.hidden = !search.value;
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
  function resetSearch() {
    search.value = '';
    filter();
  }
  clear.addEventListener('click', () => {
    resetSearch();
    search.focus();
  });
  document.querySelector('.manual').addEventListener('click', (event) => {
    const anchor = event.target.closest('a[href^="#"]');
    if (anchor && document.getElementById(anchor.hash.slice(1))?.closest('section[hidden]')) resetSearch();
  });
})();
