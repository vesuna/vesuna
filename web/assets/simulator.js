const el = (id) => document.getElementById(id);
const switches = [...document.querySelectorAll('.switch button')];
const money = (micros) => `$${(Number(micros) / 1000000).toFixed(2)}`;
const presets = [
  [50, 53, 60],
  [10, 15, 20],
];
const budget = el('budget');
const run = el('run');
const message = el('message');
let config,
  plan,
  index = 0,
  busy = false,
  record = null,
  rows = [],
  previous = null;
const cents = () => (/^\d{1,2}(?:[.,]\d{1,2})?$/.test(budget.value) ? Math.round(Number(budget.value.replace(',', '.')) * 100) : NaN);
const maxCents = () => Math.floor(Number(config.max) / 10000);
function balances(limit, spent = 0, held = 0) {
  el('left').textContent = money(limit - spent - held);
  el('spent').textContent = money(spent);
  el('held').textContent = money(held);
  el('reserved').setAttribute('width', String(Math.round(((spent + held) * 1000) / limit)));
  el('used').setAttribute('width', String(Math.round((spent * 1000) / limit)));
}
function controls() {
  for (const item of document.querySelectorAll('.controls button,input')) item.disabled = busy;
  run.disabled = busy || budget.getAttribute('aria-invalid') === 'true';
  el('minus').disabled = busy || !(cents() > 1);
  el('plus').disabled = busy || !(cents() < maxCents());
  run.textContent = busy ? 'Running…' : record ? 'Run again' : 'Run simulation';
}
function makeRows() {
  el('steps').replaceChildren();
  rows = plan.steps.map((step, i) => {
    const row = document.createElement('details');
    const head = document.createElement('summary');
    const info = document.createElement('p');
    const status = document.createElement('span');
    for (const value of [step.label, money(step.max)]) {
      const cell = document.createElement('span');
      cell.textContent = value;
      head.append(cell);
    }
    status.textContent = i < 2 ? 'Parallel' : 'Waiting';
    info.textContent = i < 2 ? `This worker requests a hold of ${money(step.max)} at the start of the job.` : 'This request waits for both workers to finish.';
    head.append(status);
    row.append(head, info);
    el('steps').append(row);
    return { status, info };
  });
}
function reset() {
  record = null;
  for (const action of el('actions').children) action.hidden = true;
  const valid = cents() >= 1 && cents() <= maxCents();
  budget.setAttribute('aria-invalid', String(!valid));
  for (const button of document.querySelectorAll('.presets button')) button.setAttribute('aria-pressed', String(Number(button.value) === cents()));
  if (valid) {
    const query = new URLSearchParams({ scenario: plan.id, budget: (cents() / 100).toFixed(2) });
    history.replaceState(null, '', `?${query}`);
  }
  makeRows();
  balances(valid ? cents() * 10000 : 1);
  if (!valid) el('left').textContent = 'N/A';
  el('stage').textContent = 'Ready';
  message.textContent = valid
    ? 'Select a request to see how it works, or run the simulation to see each decision.'
    : `Enter a budget from $0.01 to ${money(config.max)} with up to two decimal places.`;
  controls();
}
function setBudget(value) {
  budget.value = (value / 100).toFixed(2);
  reset();
}
function choose(i) {
  index = i;
  plan = config.plans[i];
  previous = null;
  switches.forEach((b, k) => {
    b.setAttribute('aria-pressed', String(k === i));
  });
  el('about').textContent =
    i === 0
      ? 'Two workers start together. A follow-up needs another $0.10 after both finish.'
      : 'Two workers each ask for $0.10 at the same time. Can both spend the last ten cents?';
  el('run').textContent = 'Run simulation';
  document.querySelector('.presets').replaceChildren(
    ...presets[i]
      .filter((x) => x <= maxCents())
      .map((value) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.value = value;
        b.textContent = money(value * 10000);
        b.onclick = () => setBudget(value);
        return b;
      }),
  );
  setBudget(Math.min(presets[i][0], maxCents()));
}
async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok)
    throw new Error(response.status === 429 ? 'The sandbox limit was reached. Try again later.' : 'Could not load the sandbox. Please try again.');
  return response.json();
}
async function playback() {
  const result = record;
  const limit = Number(result.limitMicros);
  let held = 0,
    spent = 0;
  const slow = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  busy = true;
  controls();
  makeRows();
  balances(limit);
  for (const action of el('actions').children) action.hidden = true;
  for (const [i, event] of result.events.entries()) {
    const pos = result.operations.findIndex((op) => op.operationId === event.operationId);
    const op = result.operations[pos],
      row = rows[pos];
    const max = Number(op.quotedMaxMicros),
      cost = Number(op.confirmedMicros),
      before = limit - held - spent;
    row.status.className = event.type;
    if (event.type === 'reserved') {
      held += max;
      row.status.textContent = 'On hold';
      row.info.textContent = `${money(max)} reserved from ${money(before)} available. Other workers cannot spend this hold.`;
    } else if (event.type === 'settled') {
      held -= max;
      spent += cost;
      row.status.textContent = `Spent ${money(cost)}`;
      row.info.textContent = `${money(max)} reserved, ${money(cost)} charged. ${max > cost ? `${money(max - cost)} returned to the job.` : 'The full hold was used.'}`;
    } else {
      row.status.textContent = 'Blocked';
      row.info.textContent = `${money(max)} requested with ${money(before)} available. Short by ${money(max - before)}. No request was sent.`;
    }
    balances(limit, spent, held);
    el('stage').textContent = `Replay ${i + 1} / ${result.events.length}`;
    message.textContent = `${op.label} · ${row.info.textContent}`;
    if (slow) await new Promise((resolve) => setTimeout(resolve, 650));
  }
  result.operations.forEach((op, i) => {
    if (op.state === 'not_attempted') {
      rows[i].status.textContent = 'Skipped';
      rows[i].info.textContent = 'A required earlier request was blocked.';
    }
  });
  if (
    spent !== Number(result.totals.confirmedMicros) ||
    held !== Number(result.totals.heldMicros) ||
    limit - spent - held !== Number(result.totals.availableMicros)
  )
    throw new Error('The replay differs from the statement. Run the simulation again.');
  const blocked = result.operations.filter((op) => op.state === 'denied'),
    calls = result.operations.reduce((n, op) => n + op.dispatches, 0);
  const summary =
    blocked.length === 2
      ? 'Both workers needed $0.10 each. Neither could reserve enough to start.'
      : index === 1 && blocked.length
        ? `${result.operations.find((op) => op.state === 'settled').label} reserved $0.10 first. ${blocked[0].label} saw only ${money(limit - spent)} available and never sent a request.`
        : blocked.length
          ? `${blocked.map((op) => op.label).join(' and ')} blocked. ${rows[result.operations.indexOf(blocked[0])].info.textContent}`
          : `All ${calls} requests went through. ${money(spent)} spent, ${money(limit - spent)} left.`;
  message.textContent = summary + (previous ? ` Previous run at ${money(previous.limit)}: ${previous.calls} of ${rows.length} sent.` : '');
  el('stage').textContent = `${calls} of ${rows.length} sent`;
  const target = blocked.length ? Number(plan.minimum) / 10000 : presets[index][0];
  if (target !== cents() && target <= maxCents()) {
    el('compare').hidden = false;
    el('compare').textContent = `Run at ${money(target * 10000)}`;
    el('compare').onclick = () => {
      setBudget(target);
      start({ limit, calls });
    };
  }
  el('play').hidden = false;
  el('report').href = `${result.statementUrl}?format=csv`;
  el('report').hidden = false;
}
async function start(compare = null, replay = false) {
  if (busy || run.disabled) return;
  busy = true;
  controls();
  if (window.matchMedia('(max-width:760px)').matches) document.querySelector('.ledger').scrollIntoView();
  try {
    if (!replay) {
      previous = compare;
      record = null;
      for (const action of el('actions').children) action.hidden = true;
      makeRows();
      balances(cents() * 10000);
      el('stage').textContent = 'Running';
      message.textContent = 'Checking requests against the job budget…';
      const session = await request('/api/example/session');
      record = await request('/api/example/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrfToken, 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ scenarioId: plan.id, limitMicros: String(cents() * 10000) }),
      });
    }
    await playback();
  } catch (error) {
    record = null;
    el('stage').textContent = 'Stopped';
    message.textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
}
request('/api/example/plans')
  .then((data) => {
    config = data;
    switches.forEach((b, i) => {
      b.onclick = () => choose(i);
    });
    budget.oninput = reset;
    budget.onkeydown = (e) => {
      if (e.key === 'Enter') run.click();
    };
    el('minus').onclick = () => setBudget(cents() - 1);
    el('plus').onclick = () => setBudget(cents() + 1);
    run.onclick = () => start();
    el('play').onclick = () => start(previous, true);
    const query = new URLSearchParams(location.search);
    choose(query.get('scenario') === 'worker-race' ? 1 : 0);
    const initial = query.get('budget');
    if (initial !== null) {
      budget.value = initial;
      reset();
    }
  })
  .catch(() => {
    message.textContent = 'The sandbox is unavailable. Reload this page to retry.';
  });
