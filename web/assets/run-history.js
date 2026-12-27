(() => {
  const { usd, utc, el, put, getJson } = window.JobBudget;
  const fact = (term, value) => [el('dt', { text: term }), el('dd', { text: value })];
  const voiceId = '0fabaf4370ce4346a8b2b759b29b1af1';
  const homeLink = document.getElementById('open-run');
  const description = document.getElementById('test-description');
  const voiceDescription = description?.textContent;
  const imageId = 'f3537dacd2214b26a97d9bf0f32b1d5d';
  const choices = document.getElementById('run-choices');
  const proof = document.getElementById('run-proof');
  let selectedRun = null;

  function decisionRow(op, available, crossProvider) {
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
    return el(
      'li',
      { 'data-outcome': op.state },
      el('strong', { text: label }),
      el(
        'div',
        null,
        el('b', { text: crossProvider ? (op.provider === 'deepgram' ? 'Deepgram' : 'Replicate') + ' · ' + op.label : op.label }),
        el('p', { text: detail }),
      ),
    );
  }

  function showStatement(job, path) {
    const totals = job.totals;
    const operations = job.operations;
    const lastSpend = operations.findLastIndex((op) => op.state !== 'denied');
    const image =
      job.publication.publicId === imageId && operations.find((op) => op.providerRequestId === 'k54j9zy7h9rzw0d2py3b03c1y4' && op.state === 'settled');
    const voice =
      job.publication.publicId === voiceId &&
      operations.some((op) => op.provider === 'deepgram' && op.providerRequestId === '01a2b7bd-4535-7557-b1f9-d312940aecba' && op.state === 'settled');
    if (homeLink && ((!image && !voice) || job.mode !== 'live')) throw new Error('Featured run unavailable');
    const model = voice ? 'Deepgram · Aura-2 Thalia' : 'Replicate · FLUX Schnell';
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
          el('p', { class: 'chapter', text: image || voice ? model : providers || 'Workspace' }),
          el('p', { class: 'run-date', text: (homeLink ? 'Live test' : job.publication.workspaceName) + ' · ' + utc(job.publication.publishedAt) }),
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
      voice
        ? el(
            'div',
            { class: 'voice-output' },
            el('audio', { controls: true, preload: 'none', src: '/assets/deepgram-voice.mp3', 'aria-label': 'Play the Deepgram voice clip' }),
            el(
              'details',
              null,
              el('summary', { text: 'Transcript and cost' }),
              el('p', { text: '“Vesuna checks the budget before your agent spends. When the next call costs too much, it stops here.”' }),
              el('p', { text: '100 characters at $0.030 per 1,000 characters. The app reported $0.003 at the published rate.' }),
            ),
          )
        : null,
      operations.length
        ? el(
            'ol',
            { class: 'run-timeline' },
            operations.map((op, i) => decisionRow(op, !job.limitHistory.length && i > lastSpend ? totals.availableMicros : null, voice)),
          )
        : el('p', { text: 'No requests recorded yet.' }),
      !homeLink
        ? el('a', { href: path, text: 'Inspect this statement (JSON) →' })
        : el('p', { class: 'run-source', text: 'The Vesuna team reported the cost at the published rate. Invoice verification is pending.' }),
    );
  }

  async function selectRun(item, button) {
    selectedRun = item.publicId;
    if (homeLink) {
      homeLink.href = '/proof?run=' + item.publicId + '#workspace-records';
      description.textContent =
        item.publicId === voiceId
          ? voiceDescription
          : 'In a separate test, Replicate generated one cover image. The same budget check stopped the agent from ordering a second image.';
    }
    for (const entry of choices.children) entry.setAttribute('aria-pressed', String(entry === button));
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
      const published = result.body.statements;
      const runs = homeLink ? [voiceId, imageId].map((id) => published.find((item) => item.publicId === id)).filter(Boolean) : published;
      if (!runs.length) {
        put(proof, 'No workspace statements have been published yet.');
        return;
      }
      put(
        choices,
        runs.map((item) => {
          const label = item.publicId === voiceId ? 'Voice + image' : item.publicId === imageId ? 'Image only' : utc(item.publishedAt);
          const button = el('button', { type: 'button', text: label, onclick: () => selectRun(item, button) });
          return button;
        }),
      );
      const requested = homeLink ? voiceId : (new URLSearchParams(location.search).get('run') ?? voiceId);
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
