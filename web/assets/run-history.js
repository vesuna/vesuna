(() => {
  const { usd, utc, el, put, getJson } = window.JobBudget;
  const fact = (term, value) => [el('dt', { text: term }), el('dd', { text: value })];
  const featuredId = 'f3537dacd2214b26a97d9bf0f32b1d5d';
  const choices = document.getElementById('run-choices');
  const proof = document.getElementById('run-proof');
  let selectedRun = null;

  function decisionRow(op, available) {
    let label = 'Pending';
    let detail = 'Waiting for a confirmed outcome.';
    if (op.state === 'settled') {
      label = 'Completed';
      detail = usd(op.confirmedMicros) + ' charged';
    } else if (op.state === 'released') {
      label = 'Released';
      detail = 'Hold returned. No charge.';
    } else if (op.state === 'denied') {
      label = 'Blocked';
      detail = op.reason === 'over_limit' ? usd(op.quotedMaxMicros) + ' exceeded the available budget.' : 'Request denied by the job policy.';
      if (op.reason === 'over_limit' && available !== null && BigInt(op.quotedMaxMicros) > BigInt(available)) {
        detail = usd(op.quotedMaxMicros) + ' needed, ' + usd(available) + ' left.';
      }
      if (op.dispatches === 0) detail += ' Never sent.';
    }
    return el('li', { 'data-outcome': op.state }, el('strong', { text: label }), el('div', null, el('b', { text: op.label }), el('p', { text: detail })));
  }

  function showStatement(job, path) {
    const totals = job.totals;
    const operations = job.operations;
    const image =
      job.publication.publicId === featuredId && operations.find((op) => op.providerRequestId === 'k54j9zy7h9rzw0d2py3b03c1y4' && op.state === 'settled');
    if (!choices && (!image || job.mode !== 'live')) throw new Error('Featured prediction unavailable');
    const providers = [...new Set(operations.map((op) => op.provider))].join(', ');
    const budget = el(
      'dl',
      { class: 'run-budget' },
      fact('Budget', usd(job.limitMicros)),
      fact('Spent', usd(totals.confirmedMicros)),
      fact('Left', usd(totals.availableMicros)),
    );
    put(
      proof,
      el(
        'div',
        { class: 'run-summary' },
        el(
          'div',
          { class: 'run-numbers' },
          el('p', { class: 'chapter', text: image ? 'Replicate · FLUX Schnell' : providers || 'Workspace' }),
          choices ? el('h3', { text: job.publication.workspaceName }) : el('p', { class: 'run-date', text: 'Live test · ' + utc(job.publication.publishedAt) }),
          budget,
          el('progress', { max: job.limitMicros, value: totals.confirmedMicros, 'aria-label': 'Share of budget spent' }),
          BigInt(totals.heldMicros) > 0n ? el('p', { text: usd(totals.heldMicros) + ' still on hold' }) : null,
        ),
        image
          ? el(
              'a',
              { class: 'run-art', href: '/assets/replicate-cover.webp' },
              el('img', { src: '/assets/replicate-cover.webp', alt: 'Open the generated image of sailboats at sunset', width: 1024, height: 1024 }),
              el('span', { text: 'View output ↗' }),
            )
          : null,
      ),
      operations.length
        ? el(
            'ol',
            { class: 'run-timeline' },
            operations.map((op, i) => decisionRow(op, i === operations.length - 1 && !job.limitHistory.length ? totals.availableMicros : null)),
          )
        : el('p', { text: 'No requests recorded yet.' }),
      choices
        ? el('a', { href: path, text: 'Inspect this statement (JSON) →' })
        : el('p', { class: 'run-source', text: 'The Vesuna team reported the image cost at the published rate. Invoice verification is pending.' }),
    );
  }

  async function selectRun(item, button) {
    selectedRun = item.publicId;
    for (const entry of choices?.children ?? []) entry.setAttribute('aria-pressed', String(entry === button));
    put(proof, 'Loading statement…');
    const path = '/api/statements/' + encodeURIComponent(item.publicId);
    try {
      const answer = await getJson(path);
      if (selectedRun !== item.publicId) return;
      if (!answer.ok || answer.body.publication?.publicId !== item.publicId) throw new Error();
      showStatement(answer.body, path);
    } catch {
      if (selectedRun !== item.publicId) return;
      put(proof, 'Statement unavailable. ', el('button', { type: 'button', class: 'secondary', text: 'Try again', onclick: () => selectRun(item, button) }));
    }
  }

  async function loadHistory() {
    try {
      const result = await getJson('/api/statements');
      if (!result.ok) throw new Error();
      const runs = result.body.statements;
      if (!choices) {
        const featured = runs.find((item) => item.publicId === featuredId);
        if (featured) {
          document.getElementById('open-run').href = '/proof?run=' + featuredId + '#workspace-records';
          await selectRun(featured);
        } else put(proof, 'This server has no public statement for the featured test.');
        return;
      }
      if (!runs.length) {
        put(proof, 'No workspace statements have been published yet.');
        return;
      }
      put(
        choices,
        runs.map((item) => {
          const button = el('button', { type: 'button', text: utc(item.publishedAt), onclick: () => selectRun(item, button) });
          return button;
        }),
      );
      const requested = new URLSearchParams(location.search).get('run');
      const index = Math.max(
        0,
        runs.findIndex((item) => item.publicId === requested),
      );
      selectRun(runs[index], choices.children[index]);
    } catch {
      put(proof, el('button', { type: 'button', class: 'secondary', text: 'Retry loading public statements', onclick: loadHistory }));
    }
  }

  loadHistory();
})();
