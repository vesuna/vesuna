// The owner-review page: one example job that is blocked, decided on and continued. Every figure and every
// available action comes from the server's view of that job; this file arranges them and sends the choices back.
(() => {
  const { usd, el, put, utc, getJson, setBuild, paperBrand } = window.JobBudget;

  const form = document.getElementById('start');
  const question = document.getElementById('question');
  const output = document.getElementById('output');
  const datasetNote = document.getElementById('dataset-note');
  const begin = document.getElementById('begin');
  const frameTitle = document.getElementById('frame-title');
  const statusLine = document.getElementById('status');
  const notice = document.getElementById('notice');
  const result = document.getElementById('result');
  const sheet = document.getElementById('sheet');
  const paper = document.getElementById('paper');

  const GIVE_UP_AFTER_MS = 15000;
  const STORE_KEY = 'jb-review-job';
  const STATE_TEXT = { settled: 'Completed', denied: 'Blocked', held: 'On hold', unknown: 'Outcome unknown', released: 'Released, no charge' };
  const REQUEST_TEXT = { pending: 'Waiting for the owner', approved: 'Approved', rejected: 'Refused', expired: 'Expired', lapsed: 'Lapsed, never answered' };
  const ROUTE_TEXT = {
    eligible: () => 'Fits the balance',
    needs_limit: (r) => `Needs ${usd(r.shortfallMicros)} more`,
    output_not_supported: () => 'Cannot produce this output',
    policy_excluded: () => 'Not offered: outside the data policy',
  };
  // Shown when the job moved on without this page, for example in another tab.
  const MOVED = new Set(['proposal_changed', 'not_awaiting_operator', 'owner_review_pending', 'policy_version_stale', 'review_complete', 'review_stopped']);

  const state = { options: null, csrf: null, busy: false, view: null, retry: null };

  // quiet: announced to screen readers only, for text the panel below already shows.
  const say = (text, busy = false, quiet = false) => {
    statusLine.textContent = text;
    statusLine.classList.toggle('busy', busy);
    statusLine.classList.toggle('visually-hidden', quiet);
  };

  function showNotice(lines, action) {
    put(
      notice,
      lines.map((text) => el('p', { text })),
      action ? el('button', { class: 'secondary', type: 'button', text: action.label, onclick: action.run }) : null,
    );
    notice.hidden = false;
  }

  const clearNotice = () => {
    notice.hidden = true;
    put(notice);
  };

  function setBusy(busy) {
    state.busy = busy;
    begin.disabled = busy || !state.options;
    for (const button of result.querySelectorAll('button')) button.disabled = busy;
    for (const button of notice.querySelectorAll('button')) button.disabled = busy;
  }

  const newKey = () =>
    crypto.randomUUID
      ? `web-${crypto.randomUUID()}`
      : `web-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

  const remember = (jobId) => {
    try {
      if (jobId) sessionStorage.setItem(STORE_KEY, jobId);
      else sessionStorage.removeItem(STORE_KEY);
    } catch {}
  };

  async function openSession() {
    const answer = await getJson('/api/example/session');
    if (!answer.ok) throw new Error('session');
    state.csrf = answer.body.csrfToken;
  }

  async function send(path, body, key) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GIVE_UP_AFTER_MS);
    const headers = { 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': state.csrf ?? '' };
    if (key) headers['idempotency-key'] = key;
    try {
      const response = await fetch(path, { method: 'POST', credentials: 'same-origin', signal: controller.signal, headers, body: JSON.stringify(body) });
      let json = null;
      try {
        json = await response.json();
      } catch {}
      return { status: response.status, body: json, retryAfter: response.headers.get('retry-after') };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sends one choice and shows the job as the server now has it. A retry repeats the same request with the same
   * key, so a request that did reach the server is not carried out twice.
   */
  async function act(request) {
    if (state.busy) return;
    state.retry = request;
    clearNotice();
    setBusy(true);
    say(request.busyText, true);
    let answer;
    try {
      answer = await send(request.path, request.body, request.key);
      if (answer.status === 401 || (answer.status === 403 && answer.body?.error?.code === 'csrf_invalid')) {
        await openSession();
        answer = await send(request.path, request.body, request.key);
      }
    } catch (error) {
      setBusy(false);
      say('The request did not complete.');
      showNotice(
        [
          error?.name === 'AbortError' ? 'The server did not answer within 15 seconds.' : 'The server could not be reached.',
          'The job is unchanged on this page. Trying again repeats the same request, so it cannot be carried out twice.',
        ],
        { label: 'Try again', run: () => act(state.retry) },
      );
      return;
    }
    setBusy(false);

    if (answer.status === 200 || answer.status === 201) {
      state.retry = null;
      show(answer.body, request.after?.(answer.body));
      return;
    }

    const code = answer.body?.error?.code;
    if (answer.status === 404 || answer.status === 401) {
      state.retry = null;
      remember(null);
      state.view = null;
      renderIdle();
      say('The job is no longer available.');
      showNotice(['The session that owns this job has ended, so the job can no longer be reached.', 'Start the example again to create a new job.']);
    } else if (answer.status === 409 && MOVED.has(code)) {
      state.retry = null;
      await reload();
      showNotice(['The job had already moved on, so that choice was not applied.', 'The page now shows the job as the server has it.']);
    } else if (answer.status === 429 && code === 'example_quota_reached') {
      state.retry = null;
      say('The request was not carried out.');
      showNotice(['This example job or session has used all of its requests.', 'The statement below still shows what happened.']);
    } else if (answer.status === 429) {
      const seconds = Number(answer.retryAfter);
      say('The request was not carried out.');
      showNotice([`Too many requests. Try again in ${Number.isFinite(seconds) && seconds > 0 ? `${seconds} seconds` : 'a moment'}.`, 'Nothing was changed.'], {
        label: 'Try again',
        run: () => act(state.retry),
      });
    } else if (answer.status >= 500) {
      say('The request did not complete.');
      showNotice(['The server reported an error.', 'Trying again repeats the same request, so it cannot be carried out twice.'], {
        label: 'Try again',
        run: () => act(state.retry),
      });
    } else {
      state.retry = null;
      say('The request was refused.');
      showNotice(['The server refused this request.', answer.body?.error?.message ?? 'No reason was given.']);
    }
  }

  async function reload() {
    if (!state.view) return;
    const answer = await getJson(`/api/example/reviews/${state.view.jobId}`).catch(() => null);
    if (answer?.ok) show(answer.body);
  }

  // Rendering

  function rail(view) {
    const limit = BigInt(view.limitMicros);
    const share = (micros) => (limit > 0n ? Number((BigInt(micros) * 10000n) / limit) / 100 : 0);
    const confirmed = Math.min(share(view.totals.confirmedMicros), 100);
    const bar = el(
      'div',
      {
        class: 'rail',
        role: 'img',
        'aria-label': `Confirmed ${usd(view.totals.confirmedMicros)} of the ${usd(view.limitMicros)} limit, ${Math.round(confirmed)} percent.`,
      },
      el('span', { class: 'confirmed' }),
      el('span', { class: 'held' }),
    );
    bar.children[0].style.setProperty('--share', `${confirmed}%`);
    bar.children[1].style.setProperty('--share', `${Math.min(share(view.totals.heldMicros), 100 - confirmed)}%`);
    return [
      bar,
      el(
        'div',
        { class: 'rail-caption' },
        el('span', { text: `Confirmed ${usd(view.totals.confirmedMicros)}` }),
        el('span', { text: `Limit ${usd(view.limitMicros)}` }),
      ),
    ];
  }

  function headline(view) {
    const last = view.requests.at(-1);
    const blocked = view.lastBlocked;
    const short = blocked && BigInt(blocked.shortfallMicros) > 0n;
    const need = blocked ? `The call needs up to ${usd(blocked.neededMicros)} and ${usd(blocked.availableMicros)} is left.` : '';
    if (view.stage === 'complete') {
      const refused = view.totals.rejectedCount;
      return {
        title: 'Job finished',
        explain: `Confirmed charges come to ${usd(view.totals.confirmedMicros)} of a ${usd(view.limitMicros)} limit. ${usd(view.totals.availableMicros)} is left.`,
        gap: `Calls sent: ${view.totalDispatches}. Requests refused before sending: ${refused}.`,
      };
    }
    if (view.stage === 'stopped') {
      return {
        title: 'Job stopped by the operator',
        explain: `Confirmed charges stay at ${usd(view.totals.confirmedMicros)}. The third call was never sent.`,
        gap: 'A stopped job accepts no further requests.',
      };
    }
    if (view.stage === 'owner_review') {
      const p = view.pendingRequest;
      return {
        title: 'Waiting for the owner',
        explain: `The operator asked to raise the limit from ${usd(p.fromMicros)} to ${usd(p.requestedMicros)}, so the next call fits in full.`,
        gap: 'Asking changed nothing. No call has been sent since the block.',
      };
    }
    if (last?.state === 'approved' && !view.proposal) {
      return {
        title: `Limit raised to ${usd(view.limitMicros)}`,
        explain: 'The approval sent nothing, and the blocked request stays blocked.',
        gap: `A new request gets a fresh quote and must fit the ${usd(view.totals.availableMicros)} now available.`,
      };
    }
    if (last?.state === 'rejected' && short) {
      return {
        title: `Owner kept the ${usd(view.limitMicros)} limit`,
        explain: `Nothing was sent. ${need}`,
        gap: `Still short by ${usd(blocked.shortfallMicros)}.`,
      };
    }
    if (last?.state === 'lapsed' && short) {
      return {
        title: 'The request lapsed',
        explain: `The owner did not answer in time, so the limit is unchanged. ${need}`,
        gap: `Still short by ${usd(blocked.shortfallMicros)}.`,
      };
    }
    if (short) {
      return {
        title: view.priceRaised && last?.state === 'approved' ? 'Blocked again: the price changed' : 'Third call blocked',
        explain: need,
        gap: `Short by ${usd(blocked.shortfallMicros)}. Nothing was sent.`,
      };
    }
    return { title: 'Third call not sent yet', explain: need, gap: 'Choose a route below.' };
  }

  function continueWith(routeId, price) {
    const body = price ? { routeId, price } : { routeId };
    return () =>
      act({ path: `/api/example/reviews/${state.view.jobId}/continuations`, body, key: newKey(), busyText: 'Getting a fresh quote and asking the ledger.' });
  }

  function routeItem(view, r, primaryId) {
    const canSend = view.stage === 'operator_choice' && r.status === 'eligible';
    const raise = view.priceChange.find((p) => p.routeId === r.id);
    return el(
      'li',
      { class: 'route' },
      el(
        'div',
        { class: 'route-top' },
        el('strong', { text: r.recommended ? `${r.name} · Recommended` : r.name }),
        el('span', { text: ROUTE_TEXT[r.status]?.(r) ?? r.status }),
      ),
      el('p', { text: `${r.model} · ${r.provider} · Up to ${usd(r.quotedMaxMicros)}${r.priceChanged ? ' after the simulated price change' : ''}` }),
      el('p', { text: r.constraint }),
      canSend
        ? el('button', {
            class: r.id === primaryId ? 'primary' : 'secondary',
            type: 'button',
            text: `Send on the ${r.name.toLowerCase()}`,
            onclick: continueWith(r.id),
          })
        : null,
      canSend && raise
        ? el('button', {
            class: 'secondary',
            type: 'button',
            text: `Send, but simulate a price change to ${usd(raise.raisedMaxMicros)}`,
            onclick: continueWith(r.id, 'raised'),
          })
        : null,
    );
  }

  function operatorPanel(view) {
    const jobPath = `/api/example/reviews/${view.jobId}`;
    const proposal = view.proposal;
    // One primary action: asking the owner when the preferred route is short, otherwise the recommended route.
    const primaryRoute = proposal ? null : view.routes.find((r) => r.recommended)?.id;
    const actions = el(
      'div',
      { class: 'actions' },
      proposal
        ? el('button', {
            class: 'primary',
            type: 'button',
            text: `Request ${usd(proposal.increaseMicros)} more`,
            onclick: () =>
              act({ path: `${jobPath}/limit-requests`, body: { limitMicros: proposal.limitMicros }, busyText: 'Sending the request to the owner.' }),
          })
        : null,
      el('button', {
        class: 'secondary',
        type: 'button',
        text: 'Stop the job',
        onclick: () => act({ path: `${jobPath}/stop`, body: {}, busyText: 'Stopping the job.' }),
      }),
    );
    return el(
      'div',
      { class: 'role' },
      el('h4', { text: 'Operator' }),
      proposal ? actions : null,
      el('p', { text: 'Routes for the third call. The model names are fixtures and no model runs.' }),
      el(
        'ol',
        { class: 'routes' },
        view.routes.map((r) => routeItem(view, r, primaryRoute)),
      ),
      view.noEligibleRoute ? el('p', { text: 'No eligible route.' }) : null,
      el('p', { text: view.recommendation }),
      proposal ? null : actions,
    );
  }

  function ownerPanel(view) {
    const p = view.pendingRequest;
    const decide = (decision, busyText) => () =>
      act({
        path: `/api/example/reviews/${view.jobId}/decisions`,
        body: { requestId: p.requestId, decision, expectedPolicyVersion: view.policyVersion },
        busyText,
      });
    return el(
      'div',
      { class: 'owner-review' },
      el('h4', { text: 'Simulated owner review' }),
      el('p', { text: `Raise this job's limit by ${usd(p.increaseMicros)}, from ${usd(p.fromMicros)} to ${usd(p.requestedMicros)}?` }),
      el('p', { text: 'You are playing the owner of this disposable example job. In a workspace the server checks the role, and an operator cannot approve.' }),
      el(
        'div',
        { class: 'actions' },
        el('button', {
          class: 'primary',
          type: 'button',
          text: `Raise limit to ${usd(p.requestedMicros)}`,
          onclick: decide('approve', 'Recording the approval.'),
        }),
        el('button', { class: 'secondary', type: 'button', text: `Keep ${usd(p.fromMicros)} limit`, onclick: decide('reject', 'Recording the refusal.') }),
      ),
      el('p', { class: 'field-note', text: `The request expires at ${utc(p.expiresAt)}.` }),
    );
  }

  function requestRow(op) {
    const parts = [op.provider, `Up to ${usd(op.quotedMaxMicros)}`];
    if (op.state === 'settled') {
      parts.push(`Confirmed ${usd(op.confirmedMicros)}`);
      if (BigInt(op.releasedMicros) > 0n) parts.push(`Released ${usd(op.releasedMicros)}`);
    }
    parts.push(op.dispatches === 0 ? 'Never sent' : op.dispatches === 1 ? 'Sent once' : `Sent ${op.dispatches} times`);
    return el(
      'li',
      { class: `request${op.state === 'denied' ? ' blocked' : ''}` },
      el('div', { class: 'request-top' }, el('strong', { text: op.label }), el('span', { class: 'request-state', text: STATE_TEXT[op.state] ?? op.state })),
      el('p', { class: 'where', text: parts.join(' · ') }),
      el(
        'details',
        null,
        el('summary', { text: `Details for ${op.label}` }),
        el(
          'dl',
          null,
          el('dt', { text: 'Request ID' }),
          el('dd', { text: op.operationId }),
          el('dt', { text: 'Destination' }),
          el('dd', { text: op.destination }),
          el('dt', { text: 'Reason' }),
          el('dd', { text: op.reason ?? 'None' }),
        ),
      ),
    );
  }

  function renderIdle() {
    frameTitle.textContent = 'One job, start to finish';
    sheet.hidden = true;
    put(paper);
    put(
      result,
      el(
        'div',
        { class: 'result' },
        el(
          'div',
          { class: 'decision' },
          el('p', { class: 'run-label', text: 'No job yet' }),
          el('p', { class: 'explain', text: 'Starting the example creates one simulated job and runs it until its third call is blocked.' }),
          el('p', { class: 'gap', text: 'You then decide as the operator and as the owner. The job ID stays the same throughout.' }),
        ),
        el(
          'div',
          { class: 'requests' },
          el('h3', { class: 'visually-hidden', text: 'What happens next' }),
          el(
            'ol',
            null,
            [
              'The agent makes a model call and a data lookup.',
              'It asks for a third call that does not fit the limit.',
              'The operator picks a route, asks the owner, or stops.',
            ].map((text) => el('li', { class: 'request' }, el('p', { text }))),
          ),
        ),
      ),
    );
  }

  function render(view) {
    const copy = headline(view);
    const history = view.limitHistory.map((h) => `${usd(h.fromMicros)} to ${usd(h.toMicros)}`);
    frameTitle.textContent = 'One job, start to finish';
    const heading = el('h3', { tabindex: '-1', text: copy.title });
    put(
      result,
      el(
        'div',
        { class: 'result' },
        el(
          'div',
          { class: 'decision' },
          el('p', { class: 'run-label', text: `${view.scenario.name} · ${view.task.question.text}` }),
          heading,
          el('p', { class: 'explain', text: copy.explain }),
          el('p', { class: 'gap', text: copy.gap }),
          rail(view),
          el(
            'dl',
            { class: 'figures' },
            el('dt', { text: 'Limit' }),
            el('dd', { text: usd(view.limitMicros) }),
            el('dt', { text: 'Confirmed' }),
            el('dd', { text: usd(view.totals.confirmedMicros) }),
            el('dt', { text: 'On hold' }),
            el('dd', { text: usd(view.totals.heldMicros) }),
            el('dt', { text: 'Available' }),
            el('dd', { text: usd(view.totals.availableMicros) }),
          ),
          history.length ? el('p', { class: 'blocked-note', text: `Limit raised by the owner: ${history.join(', then ')}.` }) : null,
          view.stage === 'operator_choice' ? operatorPanel(view) : null,
          view.stage === 'owner_review' ? ownerPanel(view) : null,
          view.result ? el('p', { class: 'blocked-note', text: `Fixture output. ${view.result.text}` }) : null,
          view.stage === 'complete' || view.stage === 'stopped'
            ? el('div', { class: 'actions' }, el('button', { class: 'secondary', type: 'button', text: 'Start a new job', onclick: reset }))
            : null,
          el('a', { class: 'receipt-jump', href: '#sheet-title', text: 'View job statement ↓' }),
          el(
            'p',
            { class: 'run-meta' },
            el('span', { text: `Job ${view.jobId}` }),
            el('span', { text: `Output: ${view.task.output.label} · Dataset: ${view.task.dataset.label} (fixture)` }),
            el('span', { text: `${utc(view.createdAt)} · Build ${view.build} · ${view.notice}` }),
          ),
        ),
        el(
          'div',
          { class: 'requests' },
          el('h3', { class: 'visually-hidden', text: 'Requests on this job, in order' }),
          el(
            'ol',
            null,
            view.operations.map((op) => requestRow(op)),
          ),
        ),
      ),
    );
    return { heading, copy };
  }

  function show(view, announce) {
    state.view = view;
    remember(view.jobId);
    setBuild(view.build);
    const { heading, copy } = render(view);
    say(announce ?? `${copy.title}. ${copy.explain}`, false, true);
    showStatement(view);
    heading.focus();
  }

  function reset() {
    state.view = null;
    remember(null);
    clearNotice();
    renderIdle();
    say('No job yet. Prices in this example are simulated.', false, true);
    question.focus();
  }

  // Statement, read from the same job

  async function fetchStatement(view, format) {
    let response;
    try {
      response = await fetch(`${view.statementUrl}?format=${format}`, {
        credentials: 'same-origin',
        headers: { accept: format === 'csv' ? 'text/csv' : 'application/json' },
      });
    } catch {
      throw new Error('The server did not answer. Try again.');
    }
    if (response.status === 401 || response.status === 404)
      throw new Error('The session that owns this job has ended, so its statement is no longer available.');
    if (response.status === 429) throw new Error('Too many requests. Wait a moment, then try again.');
    if (!response.ok) throw new Error('The server could not produce this statement. Try again.');
    return response;
  }

  async function download(view, format, errorLine) {
    errorLine.hidden = true;
    try {
      const response = await fetchStatement(view, format);
      const text = format === 'json' ? `${JSON.stringify(await response.json(), null, 2)}\n` : await response.text();
      const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv' }));
      const link = el('a', { href: url, download: `simulated-statement-${view.jobId}.${format}` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(`${format.toUpperCase()} statement downloaded.`);
    } catch (error) {
      errorLine.textContent = `Download failed. ${error.message}`;
      errorLine.hidden = false;
      say(`Download failed. ${error.message}`);
    }
  }

  function renderPaper(view, s) {
    const errorLine = el('p', { class: 'download-error', hidden: true });
    const money = (value) => (value === null ? 'None' : usd(value));
    const cell = (label, text, numeric) => el('td', { 'data-label': label, class: numeric ? 'num' : null, text });
    put(
      paper,
      paperBrand(),
      el('h3', { text: 'Job statement' }),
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
        el('dt', { text: 'Status' }),
        el('dd', { text: s.statusReason ? `${s.status} (${s.statusReason})` : s.status }),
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
              el('th', { scope: 'row', text: op.label }),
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
            el('th', { scope: 'row', colspan: '3', text: 'Available' }),
            el('td', { class: 'num', colspan: '3', text: usd(s.totals.availableMicros) }),
          ),
        ),
      ),
      s.limitRequests.length
        ? [
            el('h4', { text: 'Limit requests' }),
            el(
              'table',
              null,
              el('caption', { class: 'visually-hidden', text: 'Requests to change the limit of this job' }),
              el(
                'thead',
                null,
                el(
                  'tr',
                  null,
                  el('th', { scope: 'col', text: 'Request' }),
                  el('th', { scope: 'col', text: 'Decision' }),
                  el('th', { scope: 'col', class: 'num', text: 'From' }),
                  el('th', { scope: 'col', class: 'num', text: 'To' }),
                ),
              ),
              el(
                'tbody',
                null,
                s.limitRequests.map((r, index) => {
                  const shown = view.requests.find((v) => v.requestId === r.requestId)?.state ?? r.state;
                  return el(
                    'tr',
                    null,
                    el('th', { scope: 'row', text: `Limit request ${index + 1}` }),
                    cell('Decision', REQUEST_TEXT[shown] ?? shown),
                    cell('From', usd(r.fromMicros), true),
                    cell('To', usd(r.requestedMicros), true),
                  );
                }),
              ),
            ),
          ]
        : null,
      s.totals.rejectedCount > 0
        ? el('p', {
            class: 'decision-line',
            text:
              s.totals.rejectedCount === 1
                ? 'One request was blocked before it was sent. It is not a charge.'
                : `${s.totals.rejectedCount} requests were blocked before they were sent. None of them is a charge.`,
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
          'aria-label': 'Download this statement as JSON',
          onclick: () => download(view, 'json', errorLine),
        }),
        el('button', {
          class: 'secondary',
          type: 'button',
          text: 'CSV',
          'aria-label': 'Download this statement as CSV',
          onclick: () => download(view, 'csv', errorLine),
        }),
        el('button', { class: 'secondary', type: 'button', text: 'Print', 'aria-label': 'Print this statement', onclick: () => window.print() }),
        errorLine,
      ),
    );
  }

  async function showStatement(view) {
    sheet.hidden = false;
    if (!paper.firstChild) put(paper, el('p', { text: 'Loading the statement.' }));
    try {
      const statement = await (await fetchStatement(view, 'json')).json();
      if (state.view !== view) return;
      renderPaper(view, statement);
    } catch (error) {
      if (state.view !== view) return;
      put(
        paper,
        el('h3', { text: 'Job statement' }),
        el('p', { class: 'decision-line', text: `The statement could not be shown. ${error.message}` }),
        el(
          'div',
          { class: 'downloads' },
          el('button', { class: 'secondary', type: 'button', text: 'Load statement again', onclick: () => showStatement(view) }),
        ),
      );
    }
  }

  // Start

  async function load() {
    say('Loading the example.', true);
    clearNotice();
    try {
      const [options] = await Promise.all([getJson('/api/example/review-options'), openSession()]);
      if (!options.ok) throw new Error('options');
      state.options = options.body;
    } catch {
      say('');
      showNotice(['The example could not be loaded.', 'The server did not answer or refused the request. Nothing has been run.'], {
        label: 'Load again',
        run: load,
      });
      return;
    }
    const o = state.options;
    setBuild(o.build);
    put(
      question,
      o.questions.map((q) => el('option', { value: q.id, text: q.text })),
    );
    put(
      output,
      o.outputs.map((item) => el('option', { value: item.id, text: item.label })),
    );
    for (const select of [question, output]) {
      const showLabel = () => {
        select.previousElementSibling.textContent = select.selectedOptions[0]?.text ?? '';
      };
      select.onchange = showLabel;
      showLabel();
    }
    datasetNote.textContent = `Dataset: ${o.dataset.label}. ${o.dataset.note}`;
    begin.disabled = false;

    let stored = null;
    try {
      stored = sessionStorage.getItem(STORE_KEY);
    } catch {}
    if (stored && /^[A-Za-z0-9-]{1,64}$/.test(stored)) {
      const answer = await getJson(`/api/example/reviews/${stored}`).catch(() => null);
      if (answer?.ok) {
        show(answer.body);
        return;
      }
      remember(null);
    }
    renderIdle();
    say('No job yet. Prices in this example are simulated.', false, true);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.busy || !state.options) return;
    act({
      path: '/api/example/reviews',
      body: { scenarioId: state.options.id, questionId: question.value, outputId: output.value },
      key: newKey(),
      busyText: 'Running the first two calls and asking for the third.',
    });
  });

  load();
})();
