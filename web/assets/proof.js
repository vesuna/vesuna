// Shows what /api/proof reports. The verdict is the server's; this page never upgrades it.
(() => {
  const { el, put, utc, getJson, setBuild } = window.JobBudget;
  const lede = document.getElementById('proof-lede');
  const body = document.getElementById('proof-body');

  const details = document.getElementById('proof-details');

  const VERDICT = {
    passed: 'Every case passed for this build',
    failed: 'Some checks failed for this build',
    incomplete: 'The record for this build is incomplete',
    stale: 'The recorded checks are for a different build',
    invalid: 'The recorded checks could not be trusted',
    pending: 'Checks pending',
  };
  const CASE_STATUS = { pass: 'Pass', fail: 'Fail', not_run: 'Not run' };

  const fact = (term, value) => [el('dt', { text: term }), el('dd', { text: value })];

  async function load() {
    lede.textContent = 'Loading the recorded checks.';
    put(body);
    put(details);
    let answer;
    try {
      answer = await getJson('/api/proof');
    } catch {
      lede.textContent = 'The recorded checks could not be loaded because the server did not answer.';
      put(body, el('button', { class: 'secondary', type: 'button', text: 'Load again', onclick: load }));
      return;
    }
    const p = answer.body;
    if (!p || !Object.hasOwn(VERDICT, p.status)) {
      lede.textContent = 'The server could not report a verification result.';
      put(body, el('button', { class: 'secondary', type: 'button', text: 'Load again', onclick: load }));
      return;
    }
    setBuild(p.build);
    lede.textContent = 'The automated checks below run locally with simulated providers.';
    const e = p.evidence;
    put(
      body,
      el(
        'section',
        { class: 'check-record', 'data-state': p.status },
        el('p', { class: 'verdict', text: VERDICT[p.status] ?? p.status }),
        el('p', { text: p.message }),
        e
          ? el(
              'dl',
              { class: 'record-totals' },
              fact('Cases passed', e.totals.casesPassed + ' / ' + e.totals.cases),
              fact('Tests passed', e.totals.testsPassed + ' / ' + e.totals.tests),
            )
          : null,
      ),
      p.problems?.length
        ? el(
            'section',
            null,
            el('h2', { text: 'Why this is not a pass' }),
            el(
              'ul',
              null,
              p.problems.map((text) => el('li', { text })),
            ),
          )
        : null,
    );
    put(
      details,
      e
        ? el(
            'section',
            null,
            el('h2', { text: 'The recorded run' }),
            el(
              'dl',
              { class: 'facts' },
              fact('Serving build', p.build),
              fact('Recorded for commit', `${e.commit}${e.dirty ? ', with uncommitted changes' : ''}`),
              fact('Recorded', utc(e.generatedAt)),
              fact('Level', e.level),
              fact('Command', e.command),
              fact('Runtime', e.runtime),
              fact('Cases', `${e.totals.casesPassed} passed, ${e.totals.casesFailed} failed, ${e.totals.casesNotRun} not run, of ${e.totals.cases}`),
              fact('Tests', `${e.totals.testsPassed} passed, ${e.totals.testsFailed} failed, ${e.totals.testsSkipped} skipped, of ${e.totals.tests}`),
            ),
          )
        : null,
      e
        ? window.JobBudget.fold(
            'Case by case (' + e.cases.length + ')',
            el(
              'label',
              { class: 'case-filter' },
              'Find a check',
              el('input', { id: 'case-search', type: 'search', placeholder: 'Case, result or description' }),
            ),
            el('p', { id: 'case-count', 'aria-live': 'polite', text: e.cases.length + ' checks shown' }),
            el(
              'table',
              { class: 'cases' },
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', { scope: 'col', text: 'Case' }),
                  el('th', { scope: 'col', text: 'Result' }),
                  el('th', { scope: 'col', text: 'What must be shown' }),
                ),
              ),
              el(
                'tbody',
                null,
                e.cases.map((c) =>
                  el(
                    'tr',
                    null,
                    el('td', { text: `${c.id} · ${c.area}` }),
                    el('td', { text: `${CASE_STATUS[c.status] ?? c.status} (${c.tests.length} ${c.tests.length === 1 ? 'test' : 'tests'})` }),
                    el('td', { text: c.requiredEvidence }),
                  ),
                ),
              ),
            ),
          )
        : null,
      el(
        'section',
        null,
        el('h2', { text: 'Reproduce it' }),
        el('p', { text: 'From a clean checkout, with Node 26 or newer:' }),
        el('pre', null, 'npm ci\nnpm run evidence'),
      ),
    );
    const search = document.getElementById('case-search');
    if (search)
      search.addEventListener('input', () => {
        const rows = [...details.querySelectorAll('tbody tr')];
        const term = search.value.trim().toLowerCase();
        for (const row of rows) row.hidden = !row.textContent.toLowerCase().includes(term);
        document.getElementById('case-count').textContent = rows.filter((row) => !row.hidden).length + ' of ' + rows.length + ' checks shown';
      });
  }

  const { usd } = window.JobBudget;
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
      job.publication.publicId === 'f3537dacd2214b26a97d9bf0f32b1d5d' &&
      operations.find((op) => op.providerRequestId === 'k54j9zy7h9rzw0d2py3b03c1y4' && op.state === 'settled');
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
          el('h3', { text: job.publication.workspaceName }),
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
      el('a', { href: path, text: 'Inspect this statement (JSON) →' }),
    );
  }

  async function selectRun(item, button) {
    selectedRun = item.publicId;
    for (const entry of choices.children) entry.setAttribute('aria-pressed', String(entry === button));
    put(proof, 'Loading statement…');
    const path = '/api/statements/' + encodeURIComponent(item.publicId);
    try {
      const answer = await getJson(path);
      if (selectedRun !== item.publicId) return;
      if (!answer.ok) throw new Error();
      showStatement(answer.body, path);
    } catch {
      if (selectedRun === item.publicId) put(proof, 'Statement unavailable. Select another run or try again.');
    }
  }

  async function loadHistory() {
    try {
      const result = await getJson('/api/statements');
      if (!result.ok) throw new Error();
      const runs = result.body.statements;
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
      selectRun(runs[0], choices.firstElementChild);
    } catch {
      put(proof, el('button', { type: 'button', class: 'secondary', text: 'Retry loading public statements', onclick: loadHistory }));
    }
  }

  loadHistory();
  load();
})();
