(() => {
  const { el, put, utc, getJson, setBuild } = window.JobBudget;
  const lede = document.getElementById('status-lede');
  const body = document.getElementById('status-body');

  const CAPABILITY = {
    ownerReviewPage: 'Owner review',
    routeChoice: 'Route choice',
    ledger: 'Ledger',
    cliReplay: 'Command-line replay',
    httpApi: 'HTTP API',
    budgetRunPage: 'Budget run page',
    statementExport: 'Statement export',
    liveProviders: 'Live providers',
    hostedDeployment: 'Hosted deployment',
    reconciliation: 'Reconciliation',
    proofPage: 'Proof page',
    workspaceAdmin: 'Workspace admin command',
    openWorkspaces: 'Open workspaces',
    callerReportedJobs: 'Caller-reported jobs',
  };
  const fact = (term, value) => [el('dt', { text: term }), el('dd', { text: value })];
  const list = (items) =>
    el(
      'ul',
      null,
      items.map((text) => el('li', { text })),
    );

  const check = document.getElementById('check-now');
  const samples = document.getElementById('health-samples');
  function record(message, ok) {
    const now = new Date();
    samples.prepend(
      el(
        'li',
        { 'data-health': ok ? 'ok' : 'warning' },
        el('time', { datetime: now.toISOString(), text: now.toISOString().slice(11, 19) + ' UTC' }),
        el('strong', { text: message }),
      ),
    );
    if (samples.children.length > 6) samples.lastElementChild.remove();
    check.disabled = false;
  }
  check.addEventListener('click', load);
  async function load() {
    if (check.disabled) return;
    check.disabled = true;
    lede.textContent = 'Loading the current status.';
    put(body);
    delete lede.dataset.health;
    let answer;
    try {
      answer = await getJson('/status');
    } catch {
      lede.textContent = 'The status could not be loaded because the server did not answer.';
      record('No response', false);
      return;
    }
    if (!answer.body || typeof answer.body.database !== 'string' || !answer.body.capabilities) {
      lede.textContent = 'The server could not report its status.';
      record('Invalid response', false);
      return;
    }
    const s = answer.body;
    lede.dataset.health = s.database === 'ok' ? 'ok' : 'warning';
    record(s.database === 'ok' ? 'Database answering' : 'Database unavailable', s.database === 'ok');
    setBuild(s.build);
    lede.textContent =
      s.database !== 'ok'
        ? 'The server is running, but its database is not answering, so checks will fail for now.'
        : s.workspaces?.signUp === 'open'
          ? 'Workspaces are open and the ledger is answering. The example pages use simulated prices.'
          : 'The server is running. Every price is simulated and no request leaves the server.';
    put(
      body,
      el(
        'section',
        null,
        el('h2', { text: 'This build' }),
        el(
          'dl',
          { class: 'facts' },
          fact('Mode', s.workspaces?.signUp === 'open' ? 'Workspaces open, examples simulated' : 'Simulated prices'),
          fact('Build', s.build),
          fact('Schema version', String(s.schemaVersion)),
          fact('Database', s.database === 'ok' ? 'Answering' : 'Not answering'),
          fact('Checked', utc(s.checkedAt)),
          fact('Live integrations tested', s.testedLiveIntegrations.length ? s.testedLiveIntegrations.join(', ') : 'None'),
        ),
      ),
      window.JobBudget.fold(
        'Capabilities',
        el(
          'dl',
          { class: 'facts' },
          Object.entries(s.capabilities).map(([name, value]) => fact(CAPABILITY[name] ?? name, String(value))),
        ),
      ),
      el(
        'section',
        null,
        el('h2', { text: 'Providers' }),
        el(
          'dl',
          { class: 'facts' },
          s.providers.map((p) => fact(p.name, p.kind === 'test-double' ? 'In-process test double' : p.kind)),
        ),
      ),
      el('section', null, el('h2', { text: 'Known limits' }), list(s.limitations)),
    );
  }

  load();
})();
