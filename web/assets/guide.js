(() => {
  const film = document.getElementById('film');
  const player = film.querySelector('video');
  const watch = document.getElementById('watch');
  if (typeof film.showModal === 'function') {
    watch.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      film.showModal();
      player.play().catch(() => player.focus());
    });
    film.addEventListener('close', () => player.pause());
    film.addEventListener('click', (event) => {
      if (event.target === film) film.close();
    });
  }

  const steps = [
    ['Needs $0.20', '$0.50 left', 'AI model', '$0.18 spent', 'Vesuna reserves $0.20 for the summary. The model charges $0.18, so $0.02 returns to the budget.'],
    [
      'Needs $0.25',
      '$0.32 left',
      'Data service',
      '$0.25 spent',
      'The lookup fits. Both providers draw on the same report budget. After this step, $0.07 remains.',
    ],
    ['Needs $0.10', '$0.07 left', 'AI model', 'Blocked', document.getElementById('why').textContent],
  ];
  const picks = document.querySelectorAll('.step-picks button');
  for (const [index, pick] of picks.entries()) {
    pick.addEventListener('click', () => {
      for (const other of picks) other.setAttribute('aria-pressed', String(other === pick));
      document.querySelector('.journey').dataset.step = String(index + 1);
      ['ask', 'available', 'target', 'sent', 'why'].forEach((id, i) => {
        document.getElementById(id).textContent = steps[index][i];
      });
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document.querySelector('.pathway').animate(
          [
            { opacity: 0.5, transform: 'translateY(4px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 250 },
        );
      }
    });
  }
})();

(() => {
  const outcomes = [
    ['$0.50', '$0.43', '$0.07', 'Blocked', 'Keep the summary and market data. The follow-up stays blocked.'],
    ['$0.50', '$0.48', '$0.02', 'Short answer sent', 'The short answer fits the $0.07 available. Its maximum is $0.06 and its simulated charge is $0.05.'],
    ['$0.53', '$0.53', '$0.00', 'Full answer sent', 'The owner adds $0.03. A separate retry sends the standard follow-up at its simulated price of $0.10.'],
  ];
  const preview = document.getElementById('decision-preview');
  const controls = preview.querySelector('fieldset');
  const buttons = [...controls.querySelectorAll('button')];
  const note = document.getElementById('outcome-note');
  function choose(index) {
    const [limit, spent, left, result, description] = outcomes[index];
    preview.dataset.outcome = String(index);
    document.getElementById('preview-limit').textContent = limit;
    document.getElementById('preview-spent').textContent = spent;
    document.getElementById('preview-left').textContent = left;
    document.getElementById('preview-result').textContent = result;
    note.textContent = description;
    for (const [i, button] of buttons.entries()) button.setAttribute('aria-pressed', String(i === index));
  }
  for (const [i, button] of buttons.entries()) button.addEventListener('click', () => choose(i));
  controls.hidden = false;
  choose(0);

  const quoteCase = document.querySelector('.quote-case');
  const quotes = quoteCase.querySelector('fieldset');
  const decision = quoteCase.querySelector('.quote-decision');
  for (const button of quotes.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      const fits = button.dataset.quote === 'compact';
      decision.dataset.state = fits ? 'sent' : 'blocked';
      decision.querySelector('strong').textContent = fits ? 'Sent to the compact route' : 'Blocked before dispatch';
      decision.querySelector('p').textContent = fits
        ? 'The $0.06 maximum fits. The simulated call costs $0.05 and leaves $0.02.'
        : 'The $0.10 quote exceeds the $0.07 remaining. Nothing is sent.';
      for (const option of quotes.querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === button));
    });
  }
  quotes.hidden = false;

  const faq = document.getElementById('faq');
  const search = document.getElementById('faq-search');
  const groups = [...faq.querySelectorAll('h3')].map((heading) => {
    const entries = [];
    let item = heading.nextElementSibling;
    while (item?.matches('details')) {
      entries.push({ item, text: (heading.textContent + ' ' + item.textContent).toLowerCase() });
      item = item.nextElementSibling;
    }
    return { heading, entries };
  });
  function filter() {
    const words = search.value.toLowerCase().trim().split(/\s+/);
    document.getElementById('faq-clear').hidden = !search.value;
    let found = 0;
    for (const { heading, entries } of groups) {
      let visible = 0;
      for (const { item, text } of entries) {
        item.hidden = !words.every((word) => text.includes(word));
        if (!item.hidden) visible++;
      }
      heading.hidden = visible === 0;
      found += visible;
    }
    document.getElementById('faq-count').textContent = !search.value.trim()
      ? ''
      : found === 0
        ? 'No matches. Try “budget” or “API”.'
        : found + ' matching ' + (found === 1 ? 'question' : 'questions');
  }
  search.addEventListener('input', filter);
  document.getElementById('faq-clear').addEventListener('click', () => {
    search.value = '';
    filter();
    search.focus();
  });
  for (const link of faq.querySelectorAll('.faq-links a'))
    link.addEventListener('click', () => {
      search.value = '';
      filter();
    });
  document.getElementById('faq-search-tools').hidden = false;
})();
