// Shows what /api/proof reports. The verdict is the server's; this page never upgrades it.
(() => {
  const { el, put, utc, getJson, setBuild } = window.JobBudget;
  const lede = document.getElementById('proof-lede');
  const body = document.getElementById('proof-body');

  const details = document.getElementById('proof-details');

  const totals = document.getElementById('sdk-totals');
  const sources = document.querySelectorAll('#sdk-sources button');
  const labels = { 'vesuna-langchain': 'LangChain', 'vesuna-openai-agents': 'OpenAI Agents SDK', 'vesuna-vercel-ai': 'Vercel AI SDK' };
  let selected = 'unclassified';
  let snapshot;
  function drawUsage() {
    if (!snapshot) return;
    const metrics = [
      ['workspaces', 'Workspaces'],
      ['activated', 'Active'],
      ['jobs', 'Jobs'],
      ['requests', 'Requests'],
      ['settled', 'Settled'],
      ['blocked', 'Blocked'],
    ];
    put(
      totals,
      snapshot.sdkUsage.packages.map((row) =>
        el(
          'div',
          { class: 'sdk-line' },
          el('div', null, el('strong', { text: labels[row.name] }), el('code', { text: row.name })),
          el(
            'dl',
            null,
            metrics.map(([key, label]) => el('div', null, el('dt', { text: label }), el('dd', { text: row[selected][key].toLocaleString('en-US') }))),
          ),
        ),
      ),
    );
    const empty = snapshot.sdkUsage.packages.every((row) => !row[selected].requests);
    put(
      document.getElementById('sdk-note'),
      (empty ? 'No tagged requests in this group yet. ' : '') +
        (selected === 'unclassified' ? 'Other workspaces may include internal use. ' : '') +
        'Active means at least one settlement. Updated ' +
        utc(snapshot.readAt) +
        '.',
    );
  }
  for (const button of sources)
    button.addEventListener('click', () => {
      selected = button.dataset.source;
      for (const item of sources) item.setAttribute('aria-pressed', String(item === button));
      drawUsage();
    });
  async function readUsage() {
    try {
      const result = await getJson('/api/usage');
      if (!result.ok || !result.body.sdkUsage) throw Error();
      snapshot = result.body;
      drawUsage();
    } catch {
      snapshot = null;
      put(document.getElementById('sdk-note'));
      put(totals, el('button', { type: 'button', class: 'secondary', text: 'Usage unavailable. Retry', onclick: readUsage }));
    }
  }
  readUsage();
  setInterval(() => {
    if (!document.hidden) readUsage();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) readUsage();
  });
  const downloads = document.getElementById('sdk-downloads');
  downloads.closest('details').addEventListener('toggle', async (event) => {
    if (!event.target.open) return;
    try {
      const result = await getJson('/api/npm-downloads');
      if (!result.ok) throw Error();
      put(
        downloads,
        result.body.packages.map((row) =>
          el('p', {
            text:
              labels[row.name] +
              ' · ' +
              (row.window
                ? row.window.downloads.toLocaleString('en-US') + ' downloads, ' + row.window.start + ' to ' + row.window.end
                : 'No npm report available yet'),
          }),
        ),
      );
    } catch {
      put(downloads, 'npm data unavailable. Reopen to retry.');
    }
  });
  const activity = document.getElementById('activity');
  activity.addEventListener('toggle', async () => {
    if (!activity.open) return;
    const target = document.getElementById('activity-result');
    put(target, 'Reading workspace activity…');
    try {
      const { ok, body } = await getJson('/api/usage');
      if (!ok || !body.activity) throw Error();
      const measures = [
        ['requested', 'Made a request'],
        ['reportedCost', 'Reported a cost'],
        ['costAndBlockOnSameJob', 'Cost and block on one job'],
        ['multipleJobsWithCost', 'Reported costs on multiple jobs'],
      ];
      put(
        target,
        el(
          'table',
          null,
          el(
            'thead',
            null,
            el(
              'tr',
              null,
              ['Activity', 'Unclassified', 'Team', 'Checks'].map((text) => el('th', { scope: 'col', text })),
            ),
          ),
          el(
            'tbody',
            null,
            measures.map(([key, label]) =>
              el(
                'tr',
                null,
                el('th', { scope: 'row', text: label }),
                ['unclassified', 'team', 'checks'].map((group) => el('td', { text: String(body.activity[group][key]) })),
              ),
            ),
          ),
        ),
        el('p', { text: 'Read ' + utc(body.readAt) }),
      );
    } catch {
      put(target, 'Activity unavailable. Reopen to retry.');
    }
  });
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

  load();
})();
