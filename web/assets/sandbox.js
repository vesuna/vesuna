// The sandbox derives preview percentages from server quotes and the entered limit. The server decides each run.
(() => {
  const { usd, el, put, utc, getJson, setBuild, paperBrand } = window.JobBudget;

  const form = document.getElementById('composer');
  const input = document.getElementById('limit');
  const amount = document.getElementById('amount');
  const runButton = document.getElementById('run');
  const fieldError = document.getElementById('limit-error');
  const frameTitle = document.getElementById('frame-title');
  const statusLine = document.getElementById('status');
  const notice = document.getElementById('notice');
  const result = document.getElementById('result');
  const compare = document.getElementById('compare');
  const compareBody = document.getElementById('compare-body');
  const sheet = document.getElementById('sheet');
  const sheetTitle = document.getElementById('sheet-title');
  const paper = document.getElementById('paper');
  const evidence = document.getElementById('evidence');

  const SLOW_AFTER_MS = 1500;
  const GIVE_UP_AFTER_MS = 15000;
  const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  const STATE_TEXT = { settled: 'Completed', denied: 'Blocked', not_attempted: 'Not sent', unknown: 'Outcome unknown', released: 'Released, no charge' };
  const DECISION_TEXT = { completed: 'Completed', blocked: 'Blocked', incomplete: 'Stopped early' };

  const state = {
    scenario: null,
    csrf: null,
    busy: false,
    runs: [],
    shown: null,
    // Kept across a retry so a request that did reach the server is not run twice.
    pending: null,
  };

  // quiet: announced to screen readers only, for text the result panel already shows.
  const say = (text, busy = false, quiet = false) => {
    statusLine.textContent = text;
    statusLine.classList.toggle('busy', busy);
    statusLine.classList.toggle('visually-hidden', quiet);
  };

  function showNotice(lines, action) {
    put(
      notice,
      ...lines.map((text) => el('p', { text })),
      action ? el('button', { class: 'secondary', type: 'button', text: action.label, onclick: action.run }) : null,
    );
    notice.hidden = false;
  }

  const clearNotice = () => {
    notice.hidden = true;
    put(notice);
  };

  function setFieldError(text) {
    fieldError.textContent = text ?? '';
    fieldError.hidden = !text;
    amount.classList.toggle('invalid', Boolean(text));
    input.setAttribute('aria-invalid', text ? 'true' : 'false');
  }

  // The headline example is the default amount. Any other amount gets a label that promises nothing about it.
  const runLabel = () => (toMicros(input.value) === '500000' ? 'Try the $0.50 demo' : 'Run the demo');

  function setBusy(busy) {
    state.busy = busy;
    runButton.disabled = busy;
    runButton.textContent = busy ? 'Checking' : runLabel();
    for (const button of result.querySelectorAll('button')) button.disabled = busy;
  }

  /** Turns the typed dollars into the microdollar string the API takes. Exact string math, never a float. */
  function toMicros(text) {
    const match = /^\$?\s*(\d{1,9})(?:\.(\d{0,6}))?$/.exec(text.trim());
    if (!match) return null;
    return (BigInt(match[1]) * 1000000n + BigInt((match[2] ?? '').padEnd(6, '0') || '0')).toString();
  }

  const newKey = () =>
    crypto.randomUUID
      ? `web-${crypto.randomUUID()}`
      : `web-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

  async function openSession() {
    const answer = await getJson('/api/sandbox/session');
    if (!answer.ok) throw Object.assign(new Error('session'), { answer });
    state.csrf = answer.body.csrfToken;
    // 201 means the server had no live session for this browser, so earlier runs are out of reach.
    return answer.status === 201;
  }

  // Planned steps

  const [dollars, shares] = document.querySelectorAll('.chart-units button');
  function updateChart() {
    if (!state.scenario) return;
    const limit = BigInt(toMicros(input.value) ?? 0);
    const steps = state.scenario.steps;
    const budget = limit > 0n && limit <= BigInt(state.scenario.maxLimitMicros) ? limit : null;
    const first = BigInt(steps[0].quotedMaxMicros);
    const preview = document.querySelector('.quote-preview');
    preview.hidden = !budget;
    if (budget) {
      const share = document.getElementById('quote-share');
      share.max = Number(budget);
      share.value = Number(first < budget ? first : budget);
      preview.dataset.fits = String(first <= budget);
      document.getElementById('quote-cost').textContent = 'Up to ' + usd(first);
      document.getElementById('quote-caption').textContent =
        first <= budget ? 'This step fits within your ' + usd(budget) + ' budget.' : 'This step exceeds your budget by ' + usd(first - budget) + '.';
    }
    const plan = result.querySelector('.plan');
    if (!plan) return;
    const asShare = shares.getAttribute('aria-pressed') === 'true';
    const largest = Math.max(1, ...steps.map((step) => Number(step.quotedMaxMicros)));
    const max = asShare && budget ? Number(budget) : largest;
    const hint = result.querySelector('.chart-hint');
    hint.hidden = !asShare;
    hint.textContent = budget
      ? `Each bar shows the most one request could reserve from ${usd(budget)}.`
      : 'Enter a positive budget within the sandbox limit to see percentages. Showing USD.';
    for (const [index, row] of Array.from(plan.children).entries()) {
      const price = BigInt(steps[index].quotedMaxMicros);
      const over = budget && price > budget;
      const meter = row.querySelector('meter');
      meter.max = max;
      meter.value = Math.min(max, Number(price));
      row.classList.toggle('over', Boolean(over && asShare));
      const quote = row.querySelector('.step-quote');
      let amount = usd(price);
      if (asShare && budget) {
        const tenths = (price * 1000n + budget / 2n) / budget;
        amount = over ? '>100%' : price > 0n && tenths === 0n ? '<0.1%' : `${Number(tenths) / 10}%`;
      }
      put(quote, el('span', { text: asShare && budget ? (over ? '' : 'Max ') : 'Up to ' }), amount);
      row.querySelector('.step-detail').textContent = over
        ? `This request alone needs ${usd(price)}. That exceeds the entire ${usd(budget)} budget.`
        : `Vesuna checks for ${usd(price)} before sending this request to ${steps[index].provider}. Any unused amount returns to the budget.`;
    }
  }

  for (const button of [dollars, shares]) {
    button.addEventListener('click', () => {
      dollars.setAttribute('aria-pressed', String(button === dollars));
      shares.setAttribute('aria-pressed', String(button === shares));
      updateChart();
    });
  }

  const stepNames = { 'Model step': 'AI summary', 'Additional request': 'Follow-up analysis' };
  const displayName = (label) => stepNames[label] ?? label;
  function renderPlanned() {
    frameTitle.textContent = 'Client report';
    const rows = state.scenario.steps.map((step, index) => {
      const summary = el(
        'summary',
        { class: 'plan-step' },
        el('span', { class: 'step-index', text: String(index + 1).padStart(2, '0') }),
        el('span', { class: 'step-name' }, el('strong', { text: displayName(step.label) }), el('span', { class: 'where', text: step.provider })),
        el('meter', { 'aria-hidden': 'true', min: 0 }),
        el('span', { class: 'step-quote' }),
        el('span', { class: 'request-state', text: 'Planned' }),
      );
      return el('li', null, el('details', null, summary, el('p', { class: 'step-detail' })));
    });
    put(result, el('ol', { class: 'plan', 'aria-label': 'Planned requests' }, rows), el('p', { class: 'chart-hint', 'aria-live': 'polite' }));
    updateChart();
  }

  async function loadScenario() {
    say('Loading the planned requests.', true);
    clearNotice();
    put(result);
    runButton.disabled = true;
    try {
      const [scenario] = await Promise.all([getJson('/api/sandbox/scenario'), openSession()]);
      if (!scenario.ok) throw new Error('scenario');
      state.scenario = scenario.body;
      setBuild(scenario.body.build);
    } catch {
      say('');
      showNotice(['The planned requests could not be loaded.', 'The server did not answer or refused the request. Nothing has been run.'], {
        label: 'Load again',
        run: loadScenario,
      });
      return;
    }
    runButton.disabled = false;
    say('Planned requests. Prices in this sandbox are simulated.', false, true);
    renderPlanned();
  }

  // One run

  function decisionCopy(run) {
    const d = run.decision;
    const count = run.operations.length;
    if (d.status === 'completed') {
      return {
        title: `All ${(COUNT_WORDS[count] ?? String(count)).toLowerCase()} requests completed`,
        explain: `Confirmed charges come to ${usd(run.totals.confirmedMicros)} of a ${usd(run.limitMicros)} budget.`,
        gap: `${usd(run.totals.availableMicros)} left.`,
      };
    }
    if (d.status === 'blocked' && d.shortfallMicros !== null && d.shortfallMicros !== undefined) {
      return {
        title: 'Request blocked',
        explain: `This step needs up to ${usd(d.neededMicros)}. You have ${usd(d.availableMicros)} left.`,
        gap: `Short by ${usd(d.shortfallMicros)}. ${displayName(d.label)} was not sent.`,
      };
    }
    return {
      title: d.status === 'blocked' ? 'Request blocked' : 'Job stopped early',
      explain: d.label ? `${displayName(d.label)} did not complete.` : 'The job did not complete.',
      gap: d.reason ? `Reason recorded by the server: ${d.reason}.` : '',
    };
  }

  function rail(run) {
    const limit = BigInt(run.limitMicros);
    const share = (micros) => (limit > 0n ? Number((BigInt(micros) * 10000n) / limit) / 100 : 0);
    const confirmed = share(run.totals.confirmedMicros);
    const bar = el(
      'div',
      {
        class: 'rail',
        role: 'img',
        'aria-label': `Confirmed ${usd(run.totals.confirmedMicros)} of the ${usd(run.limitMicros)} limit, ${Math.round(confirmed)} percent.`,
      },
      el('span', { class: 'confirmed' }),
      el('span', { class: 'held' }),
    );
    bar.children[0].style.setProperty('--share', `${Math.min(confirmed, 100)}%`);
    bar.children[1].style.setProperty('--share', `${Math.min(share(run.totals.heldMicros), 100 - Math.min(confirmed, 100))}%`);
    return [
      bar,
      el(
        'div',
        { class: 'rail-caption' },
        el('span', { text: `Confirmed ${usd(run.totals.confirmedMicros)}` }),
        el('span', { text: `Limit ${usd(run.limitMicros)}` }),
      ),
    ];
  }

  function requestRow(op, fresh) {
    const parts = [op.provider, `Up to ${usd(op.quotedMaxMicros)}`];
    if (op.state === 'settled') {
      parts.push(`Confirmed ${usd(op.confirmedMicros)}`);
      if (BigInt(op.releasedMicros) > 0n) parts.push(`Released ${usd(op.releasedMicros)}`);
    }
    return el(
      'li',
      { class: `request${op.state === 'denied' ? ' blocked' : ''}${op.state === 'denied' && fresh ? ' fresh' : ''}` },
      el(
        'div',
        { class: 'request-top' },
        el('strong', { text: displayName(op.label) }),
        el('span', { class: 'request-state', text: STATE_TEXT[op.state] ?? op.state }),
      ),
      el('p', { class: 'where', text: parts.join(' · ') }),
      el(
        'details',
        null,
        el('summary', { text: `Details for ${displayName(op.label)}` }),
        el(
          'dl',
          null,
          el('dt', { text: 'API label' }),
          el('dd', { text: op.label }),
          el('dt', { text: 'Request ID' }),
          el('dd', { text: op.operationId ?? 'None. The request was never created.' }),
          el('dt', { text: 'Destination' }),
          el('dd', { text: op.destination }),
          el('dt', { text: 'Times sent' }),
          el('dd', { text: String(op.dispatches) }),
          el('dt', { text: 'Reason' }),
          el('dd', { text: op.reason ?? 'None' }),
        ),
      ),
    );
  }

  function renderRun(entry, fresh) {
    const run = entry.data;
    const copy = decisionCopy(run);
    const canRetry = run.decision.status !== 'completed' && run.minimumLimitToCompleteMicros && !entry.kept;
    frameTitle.textContent = `Run ${entry.number} result`;
    const heading = el('h3', { tabindex: '-1', text: copy.title });
    put(
      result,
      el(
        'div',
        { class: 'result' },
        el(
          'div',
          { class: 'decision' },
          el('p', { class: 'run-label', text: `Run ${entry.number} · Budget ${usd(run.limitMicros)} · ${run.scenario.name}` }),
          heading,
          el('p', { class: 'explain', text: copy.explain }),
          copy.gap ? el('p', { class: 'gap', text: copy.gap }) : null,
          rail(run),
          el(
            'dl',
            { class: 'figures' },
            el('dt', { text: 'Confirmed' }),
            el('dd', { text: usd(run.totals.confirmedMicros) }),
            el('dt', { text: 'On hold' }),
            el('dd', { text: usd(run.totals.heldMicros) }),
            el('dt', { text: 'Released back to the budget' }),
            el('dd', { text: usd(run.totals.releasedMicros) }),
            el('dt', { text: 'Available' }),
            el('dd', { text: usd(run.totals.availableMicros) }),
          ),
          canRetry
            ? el(
                'div',
                { class: 'actions' },
                el('button', {
                  class: 'primary',
                  type: 'button',
                  text: `Run again with ${usd(run.minimumLimitToCompleteMicros)}`,
                  onclick: () => {
                    input.value = usd(run.minimumLimitToCompleteMicros).slice(1);
                    updateChart();
                    submit();
                  },
                }),
                el('button', { class: 'secondary', type: 'button', text: 'Keep partial result', onclick: () => keepPartial(entry) }),
              )
            : null,
          canRetry
            ? el('p', { class: 'next-job' }, 'A new run starts a separate job. ', el('a', { text: 'Try owner approval in another example', href: '/review' }))
            : null,
          entry.kept ? el('p', { class: 'blocked-note', text: 'Partial result kept. The statement below lists what was charged.' }) : null,
          el('a', { class: 'receipt-jump', href: '#sheet-title', text: 'View job statement ↓' }),
          el(
            'p',
            { class: 'run-meta' },
            el('span', { text: `Job ${run.jobId}` }),
            el('span', { text: `${utc(run.createdAt)} · Build ${run.build} · ${run.notice}` }),
          ),
        ),
        el(
          'div',
          { class: 'requests' },
          el('h3', { class: 'visually-hidden', text: 'Requests in order' }),
          el(
            'ol',
            null,
            run.operations.map((op) => requestRow(op, fresh)),
          ),
        ),
      ),
    );
    return heading;
  }

  function keepPartial(entry) {
    entry.kept = true;
    renderRun(entry, false);
    say(`Run ${entry.number}: partial result kept.`);
    showStatement(entry, true);
  }

  // Compare

  function renderCompare() {
    if (state.runs.length < 2) {
      compare.hidden = true;
      return;
    }
    const pair = state.runs.slice(-2);
    const sent = (run) => `${run.operations.filter((op) => op.dispatches > 0).length} of ${run.operations.length}`;
    const rows = [
      ['Decision', (r) => DECISION_TEXT[r.decision.status] ?? r.decision.status],
      ['Budget', (r) => usd(r.limitMicros)],
      ['Confirmed', (r) => usd(r.totals.confirmedMicros)],
      ['Released back', (r) => usd(r.totals.releasedMicros)],
      ['Available', (r) => usd(r.totals.availableMicros)],
      ['Requests sent', sent],
      ['Blocked step', (r) => (r.decision.status === 'blocked' ? displayName(r.decision.label) : 'None')],
      ['Job', (r) => r.jobId],
    ];
    put(
      compareBody,
      el(
        'table',
        null,
        el('caption', { class: 'visually-hidden', text: 'The two most recent runs side by side' }),
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', { scope: 'col', text: 'Measure' }),
            pair.map((e) => el('th', { scope: 'col', text: `Run ${e.number}` })),
          ),
        ),
        el(
          'tbody',
          null,
          rows.map(([label, read]) => {
            const values = pair.map((e) => read(e.data));
            return el(
              'tr',
              { class: values[0] !== values[1] && label !== 'Job' ? 'differs' : null },
              el('th', { scope: 'row', text: label }),
              values.map((text) => el('td', { text })),
            );
          }),
        ),
      ),
      el(
        'div',
        { class: 'downloads' },
        pair.map((e) => el('button', { class: 'secondary', type: 'button', text: `Show run ${e.number} statement`, onclick: () => showStatement(e, true) })),
      ),
    );
    compare.hidden = false;
  }

  // Statement

  async function fetchStatement(entry, format) {
    let response;
    try {
      response = await fetch(`${entry.data.statementUrl}?format=${format}`, {
        credentials: 'same-origin',
        headers: { accept: format === 'csv' ? 'text/csv' : 'application/json' },
      });
    } catch {
      throw new Error('The statement could not be fetched because the server did not answer. Try again.');
    }
    if (response.status === 401 || response.status === 404) {
      entry.expired = true;
      throw new Error('The session that owns this run has ended, so its statement is no longer available. Run the check again to create a new one.');
    }
    if (response.status === 429) throw new Error('Too many requests. Wait a moment, then try again.');
    if (!response.ok) throw new Error('The server could not produce this statement. Try again.');
    return response;
  }

  async function download(entry, format, errorLine) {
    errorLine.hidden = true;
    try {
      const response = await fetchStatement(entry, format);
      const text = format === 'json' ? `${JSON.stringify(await response.json(), null, 2)}\n` : await response.text();
      const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv' }));
      const link = el('a', { href: url, download: `sandbox-statement-${entry.data.jobId}.${format}` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(`Run ${entry.number}: ${format.toUpperCase()} statement downloaded.`);
    } catch (error) {
      errorLine.textContent = `Download failed. ${error.message}`;
      errorLine.hidden = false;
      say(`Download failed. ${error.message}`);
    }
  }

  function renderPaper(entry, s) {
    const errorLine = el('p', { class: 'download-error', hidden: true });
    const money = (value) => (value === null ? 'None' : usd(value));
    const cell = (label, text, numeric) => el('td', { 'data-label': label, class: numeric ? 'num' : null, text });
    put(
      paper,
      paperBrand(),
      el('h3', { text: `Job statement, run ${entry.number}` }),
      el('p', { class: 'paper-mode', text: s.notice ?? `Mode: ${s.mode}` }),
      el(
        'dl',
        { class: 'meta' },
        el('dt', { text: 'Job' }),
        el('dd', { text: s.jobId }),
        el('dt', { text: 'Generated' }),
        el('dd', { text: utc(s.generatedAt) }),
        el('dt', { text: 'Build' }),
        el('dd', { text: `${s.build}, schema ${s.schemaVersion}` }),
        el('dt', { text: 'Limit' }),
        el('dd', { text: `${usd(s.limitMicros)} ${s.currency}` }),
      ),
      el(
        'table',
        null,
        el('caption', { class: 'visually-hidden', text: 'Requests on this statement' }),
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', { scope: 'col', text: 'Request' }),
            el('th', { scope: 'col', text: 'Outcome' }),
            el('th', { scope: 'col', class: 'num', text: 'Maximum' }),
            el('th', { scope: 'col', class: 'num', text: 'Confirmed' }),
            el('th', { scope: 'col', class: 'num', text: 'Released' }),
            el('th', { scope: 'col', class: 'num', text: 'Sent' }),
          ),
        ),
        el(
          'tbody',
          null,
          s.operations.map((op) =>
            el(
              'tr',
              null,
              el('th', { scope: 'row', text: displayName(op.label) }),
              cell('Outcome', STATE_TEXT[op.state] ?? op.state),
              cell('Maximum', usd(op.quotedMaxMicros), true),
              cell('Confirmed', money(op.confirmedMicros), true),
              cell('Released', usd(op.releasedMicros), true),
              cell('Sent', String(op.dispatches), true),
            ),
          ),
        ),
        el(
          'tfoot',
          null,
          el(
            'tr',
            null,
            el('th', { scope: 'row', colspan: '3', text: 'Confirmed total' }),
            el('td', { class: 'num', colspan: '3', text: usd(s.totals.confirmedMicros) }),
          ),
          el(
            'tr',
            null,
            el('th', { scope: 'row', colspan: '3', text: 'Available at the end' }),
            el('td', { class: 'num', colspan: '3', text: usd(s.totals.availableMicros) }),
          ),
        ),
      ),
      s.totals.rejectedCount > 0
        ? el('p', {
            class: 'decision-line',
            text:
              s.totals.rejectedCount === 1
                ? 'One request was blocked before it was sent.'
                : `${s.totals.rejectedCount} requests were blocked before they were sent.`,
          })
        : null,
      el('p', { class: 'fine', text: `Left out of every export: ${s.omissions.join('; ')}.` }),
      el(
        'div',
        { class: 'downloads' },
        el('span', { text: 'Download statement' }),
        el('button', {
          class: 'secondary',
          type: 'button',
          text: 'JSON',
          'aria-label': `Download run ${entry.number} statement as JSON`,
          onclick: () => download(entry, 'json', errorLine),
        }),
        el('button', {
          class: 'secondary',
          type: 'button',
          text: 'CSV',
          'aria-label': `Download run ${entry.number} statement as CSV`,
          onclick: () => download(entry, 'csv', errorLine),
        }),
        el('button', { class: 'secondary', type: 'button', text: 'Print', 'aria-label': `Print run ${entry.number} statement`, onclick: () => window.print() }),
        errorLine,
      ),
    );
  }

  async function showStatement(entry, focus) {
    state.shown = entry;
    sheet.hidden = false;
    put(paper, el('p', { text: `Loading the statement for run ${entry.number}.` }));
    try {
      const response = await fetchStatement(entry, 'json');
      const statement = await response.json();
      if (state.shown !== entry) return;
      renderPaper(entry, statement);
    } catch (error) {
      if (state.shown !== entry) return;
      put(
        paper,
        el('h3', { text: `Job statement, run ${entry.number}` }),
        el('p', { class: 'decision-line', text: `The statement could not be shown. ${error.message}` }),
        entry.expired
          ? null
          : el(
              'div',
              { class: 'downloads' },
              el('button', { class: 'secondary', type: 'button', text: 'Load statement again', onclick: () => showStatement(entry, false) }),
            ),
      );
    }
    if (focus) sheetTitle.focus();
  }

  // Submitting

  async function post(pending) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GIVE_UP_AFTER_MS);
    try {
      const response = await fetch('/api/sandbox/jobs', {
        method: 'POST',
        credentials: 'same-origin',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': state.csrf ?? '', 'idempotency-key': pending.key },
        body: JSON.stringify({ scenarioId: state.scenario.id, limitMicros: pending.limitMicros }),
      });
      let body = null;
      try {
        body = await response.json();
      } catch {}
      return { status: response.status, body, retryAfter: response.headers.get('retry-after') };
    } finally {
      clearTimeout(timer);
    }
  }

  function failed(lines, retry) {
    say('The check did not run.');
    showNotice(lines, retry ? { label: 'Try again', run: () => attempt(state.pending) } : null);
  }

  async function attempt(pending) {
    if (state.busy || !pending) return;
    clearNotice();
    setBusy(true);
    say('Checking the budget.', true);
    const slow = setTimeout(() => say('Still checking. The server has not answered yet.', true), SLOW_AFTER_MS);
    let answer;
    let sessionReplaced = false;
    try {
      answer = await post(pending);
      // An ended session or a stale token is repaired once, then the same request is sent again.
      if (answer.status === 401 || (answer.status === 403 && answer.body?.error?.code === 'csrf_invalid')) {
        sessionReplaced = (await openSession()) && state.runs.length > 0;
        answer = await post(pending);
      }
    } catch (error) {
      clearTimeout(slow);
      setBusy(false);
      const timedOut = error?.name === 'AbortError';
      failed(
        [
          timedOut ? 'The server did not answer within 15 seconds.' : 'The server could not be reached.',
          'Your budget and earlier results are unchanged. Trying again repeats the same request, so it cannot run twice.',
        ],
        true,
      );
      return;
    }
    clearTimeout(slow);
    setBusy(false);

    if (sessionReplaced) for (const entry of state.runs) entry.expired = true;

    if (answer.status === 200 || answer.status === 201) {
      state.pending = null;
      const entry = { number: state.runs.length + 1, data: answer.body, kept: false, expired: false };
      state.runs.push(entry);
      setBuild(entry.data.build);
      const heading = renderRun(entry, true);
      const copy = decisionCopy(entry.data);
      say(`Run ${entry.number}: ${copy.title}. ${copy.explain}`, false, true);
      if (sessionReplaced)
        showNotice(['Your earlier session had ended, so a new one was started.', 'Statements from runs before this one can no longer be downloaded.']);
      renderCompare();
      showStatement(entry, false);
      heading.focus();
      return;
    }

    const code = answer.body?.error?.code;
    if (answer.status === 429 && code === 'sandbox_quota_reached') {
      state.pending = null;
      failed(['This session has used all of its sandbox runs.', 'Earlier results stay on this page until the session ends.'], false);
    } else if (answer.status === 429) {
      const seconds = Number(answer.retryAfter);
      failed([`Too many requests. Try again in ${Number.isFinite(seconds) && seconds > 0 ? `${seconds} seconds` : 'a moment'}.`, 'Nothing was run.'], true);
    } else if (answer.status === 400 || answer.status === 422) {
      state.pending = null;
      say('The check did not run.');
      setFieldError(answer.body?.error?.message ?? 'The server did not accept this amount.');
      input.focus();
    } else if (answer.status === 401 || answer.status === 403) {
      failed(['A sandbox session could not be started, so the check did not run.', 'Reloading the page starts a fresh session.'], true);
    } else {
      failed(
        [
          'The server reported an error and the check did not finish.',
          'Nothing is charged in this sandbox. Trying again repeats the same request, so it cannot run twice.',
        ],
        true,
      );
    }
  }

  function submit() {
    if (state.busy || !state.scenario) return;
    const limitMicros = toMicros(input.value);
    if (limitMicros === null) {
      setFieldError('Enter dollars as a number with up to six decimal places, such as 0.50.');
      input.focus();
      return;
    }
    if (BigInt(limitMicros) > BigInt(state.scenario.maxLimitMicros)) {
      setFieldError(`The sandbox accepts budgets up to ${usd(state.scenario.maxLimitMicros)}.`);
      input.focus();
      return;
    }
    setFieldError(null);
    state.pending = { key: newKey(), limitMicros };
    attempt(state.pending);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  input.addEventListener('input', () => {
    updateChart();
    if (!state.busy) runButton.textContent = runLabel();
    if (!fieldError.hidden) setFieldError(null);
  });

  getJson('/api/proof').then(
    (answer) => {
      if (answer.ok && typeof answer.body.message === 'string')
        put(evidence, `${answer.body.message}. `, el('a', { href: '/proof', text: 'Open the proof page' }));
    },
    () => {},
  );

  loadScenario();
})();
