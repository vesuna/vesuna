// Shows what /api/proof reports. The verdict is the server's; this page never upgrades it.
(() => {
  const { el, put, utc, getJson, setBuild } = window.JobBudget;
  const lede = document.getElementById('proof-lede');
  const body = document.getElementById('proof-body');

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
    let answer;
    try {
      answer = await getJson('/api/proof');
    } catch {
      lede.textContent = 'The recorded checks could not be loaded because the server did not answer.';
      put(body, el('button', { class: 'secondary', type: 'button', text: 'Load again', onclick: load }));
      return;
    }
    const p = answer.body;
    setBuild(p.build);
    lede.textContent = 'Results recorded by the test suite on a local machine, against test doubles. No hosted test and no customer result is included.';
    const e = p.evidence;
    put(
      body,
      el('section', null, el('p', { class: 'verdict', text: VERDICT[p.status] ?? p.status }), el('p', { text: p.message })),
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
        ? el(
            'section',
            null,
            el('h2', { text: 'Case by case' }),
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
  }

  load();
})();
