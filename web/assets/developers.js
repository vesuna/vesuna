(() => {
  function reportBody(limitMicros) {
    return { scenarioId: 'market-brief', limitMicros };
  }
  async function runReport(limitMicros) {
    const session = await fetch('/api/example/session');
    if (!session.ok) throw new Error('Session unavailable');
    const { csrfToken } = await session.json();
    const response = await fetch('/api/example/jobs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify(reportBody(limitMicros)),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  const { usd, setBuild, getJson, el } = window.JobBudget;
  const button = document.getElementById('api-run');
  const state = document.getElementById('api-state');
  const summary = document.getElementById('api-summary');
  const data = document.getElementById('result-data');
  const responseFold = window.JobBudget.fold('Full JSON response');
  if (document.querySelector('.manual')) responseFold.open = false;
  data.replaceWith(responseFold);
  responseFold.append(data);
  responseFold.hidden = true;
  const statementLink = document.getElementById('run-statement');
  const next = document.getElementById('result-next');
  const review = document.getElementById('review-example');
  const note = document.getElementById('decision-note');
  const dispatchList = document.getElementById('dispatch-list');
  const example = document.getElementById('client-code');
  const pick = () => document.querySelector('input[name=budget]:checked').value;
  const requestBody = document.getElementById('request-body');
  const choices = document.querySelector('.api-input fieldset');
  function reset() {
    if (requestBody) requestBody.textContent = JSON.stringify(reportBody(pick()), null, 2);
    example.textContent = `${reportBody.toString().replace(/^ {2}/gm, '')}\n\n${runReport.toString().replace(/^ {2}/gm, '')}\n\nconsole.log(await runReport('${pick()}'));`;
    next.hidden = true;
    responseFold.hidden = true;
    data.hidden = true;
    dispatchList.hidden = true;
    state.textContent = `Expected at ${usd(pick())}`;
    summary.textContent =
      pick() === '500000'
        ? 'Two steps cost $0.43. The last step needs $0.10, so it stays blocked.'
        : 'All three steps fit. The final request leaves $0.00 available.';
  }
  choices.addEventListener('change', reset);
  reset();
  button.disabled = false;
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    choices.disabled = button.disabled = true;
    state.textContent = 'Running a new simulated job…';
    summary.textContent = '';
    next.hidden = true;
    responseFold.hidden = true;
    data.hidden = true;
    dispatchList.hidden = true;
    try {
      const job = await runReport(pick());
      setBuild(job.build);
      const last = job.operations.at(-1);
      state.textContent = `Simulated response · ${job.decision.status}`;
      summary.textContent =
        usd(job.totals.confirmedMicros) +
        ' spent. ' +
        usd(job.totals.availableMicros) +
        ' left. Final step sent ' +
        last.dispatches +
        (last.dispatches === 1 ? ' time.' : ' times.');
      data.textContent = JSON.stringify(job, null, 2);
      statementLink.href = job.statementUrl;
      const blocked = job.decision.status === 'blocked';
      review.hidden = !blocked;
      note.textContent = blocked
        ? 'The follow-up needed $0.10. It was never sent, so it added no charge. To try asking the owner for the extra $0.03, open the separate review example.'
        : 'All three steps fit the budget. No approval is needed. The statement lists what each step cost.';
      next.hidden = false;
      const labels = { 'Model step': 'AI summary', 'Additional request': 'Follow-up analysis' };
      dispatchList.replaceChildren(
        ...job.operations.map((op) =>
          el(
            'li',
            null,
            el('span', { text: labels[op.label] ?? op.label }),
            el('strong', { text: op.dispatches === 0 ? 'Never sent' : op.dispatches === 1 ? 'Sent once' : op.dispatches + ' sends' }),
          ),
        ),
      );
      dispatchList.hidden = false;
      responseFold.hidden = false;
      data.hidden = false;
    } catch (error) {
      state.textContent = 'No result available';
      summary.textContent =
        error.message === 'HTTP 429'
          ? 'Rate limit reached. Wait before starting another job.'
          : 'Could not confirm the result. Check your connection. Another click starts a separate simulated job.';
    } finally {
      choices.disabled = button.disabled = false;
    }
  });
  function revealTool() {
    const example = document.getElementById(location.hash.slice(1));
    if (example?.matches('#frameworks details')) example.open = true;
  }
  revealTool();
  window.addEventListener('hashchange', revealTool);
  for (const block of document.querySelectorAll('pre code')) {
    const copy = el('button', { class: 'copy', type: 'button', text: 'Copy code' });
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(block.textContent);
        copy.textContent = 'Copied';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(block);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        copy.textContent = 'Selected for manual copy';
      }
      setTimeout(() => {
        copy.textContent = 'Copy code';
      }, 2200);
    });
    block.parentElement.before(copy);
  }
  getJson('/api/proof').then(
    (answer) => {
      if (answer.ok) setBuild(answer.body.build);
    },
    () => {},
  );
})();
