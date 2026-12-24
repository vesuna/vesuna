(() => {
  const { el, put } = window.JobBudget;
  const money = (cents) => '$' + (cents / 100).toFixed(2);
  const slider = document.getElementById('lab-limit');
  if (slider) {
    const steps = [
      ['Summary', 20, 18],
      ['Market data', 25, 25],
      ['Follow-up', 10, 10],
    ];
    const y = (cents) => 148 - 2.2 * cents;
    function draw() {
      const cap = Number(slider.value);
      const points = [[16, y(0)]];
      let spent = 0;
      let sent = 0;
      const labels = steps.map(([name, quote, charge], i) => {
        const allowed = sent === i && spent + quote <= cap;
        const blocked = !allowed && sent === i;
        if (allowed) {
          spent += charge;
          sent++;
        }
        points.push([94 + i * 148, y(spent)]);
        return el(
          'div',
          { 'data-result': allowed ? 'sent' : blocked ? 'blocked' : 'waiting' },
          el('small', { text: name }),
          el('strong', { text: allowed ? money(charge) : blocked ? 'Blocked' : 'Skipped' }),
        );
      });
      const path = 'M' + points.map((pair) => pair.join(' ')).join(' L');
      document.getElementById('plot-line').setAttribute('d', path);
      document.getElementById('plot-fill').setAttribute('d', path + ' L390 148 Z');
      const ceiling = document.getElementById('plot-ceiling');
      ceiling.setAttribute('y1', y(cap));
      ceiling.setAttribute('y2', y(cap));
      const dots = points.slice(1).map(([x, height]) => {
        const node = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        node.setAttribute('cx', x);
        node.setAttribute('cy', height);
        node.setAttribute('r', 4);
        return node;
      });
      document.getElementById('plot-points').replaceChildren(...dots);
      put(document.getElementById('plot-stages'), labels);
      document.getElementById('lab-value').textContent = money(cap);
      slider.setAttribute('aria-valuetext', money(cap));
      document.getElementById('plot-reading').textContent = sent + ' of 3 steps completed. ' + money(spent) + ' spent, ' + money(cap - spent) + ' left.';
    }
    slider.addEventListener('input', draw);
    draw();
    document.getElementById('use-limit').addEventListener('click', () => {
      const input = document.getElementById('limit');
      input.value = (Number(slider.value) / 100).toFixed(2);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
  }
  function pick(buttons, onPick) {
    for (const [i, button] of buttons.entries()) {
      button.addEventListener('click', () => {
        for (const [j, other] of buttons.entries()) other.setAttribute('aria-pressed', String(i === j));
        onPick(i);
      });
    }
  }
  const decision = document.querySelector('.decision-lab');
  if (decision) {
    const states = [
      [50, 43, 0, 'The next step needs $0.10. Only $0.07 remains.'],
      [53, 43, 0, 'The owner added $0.03. The limit changed and the blocked step is still unsent.'],
      [53, 53, 1, 'On retry, the fresh $0.10 quote fits. This example finishes with $0.00 left.'],
    ];
    pick([...decision.querySelectorAll('button')], (i) => {
      const [limit, spent, sent, note] = states[i];
      for (const [id, value] of Object.entries({ limit: money(limit), spent: money(spent), sent: sent === 1 ? '1 time' : '0 times', note }))
        document.getElementById('ticket-' + id).textContent = value;
    });
  }
  const picks = document.getElementById('endpoint-picks');
  if (picks) {
    const rows = [...document.querySelectorAll('.endpoint-walk dl > div')];
    const buttons = ['Request', 'Approve', 'Retry', 'Inspect'].map((name, i) => el('button', { type: 'button', 'aria-pressed': String(!i), text: name }));
    picks.replaceChildren(...buttons);
    const show = (i) =>
      rows.forEach((row, j) => {
        row.hidden = i !== j;
      });
    pick(buttons, show);
    show(0);
  }
})();
