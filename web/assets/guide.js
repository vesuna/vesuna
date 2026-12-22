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
