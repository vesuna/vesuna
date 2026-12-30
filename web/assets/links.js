// Official links page: shows the token record from /.well-known/vesuna.json, or says that none is listed.
(() => {
  const { el, put, utc, getJson, setBuild } = window.JobBudget;
  const state = document.getElementById('token-state');
  const body = document.getElementById('token-body');
  const ADDRESS = /^0x[0-9a-f]{40}$/;
  const fact = (term, ...value) => [el('dt', { text: term }), el('dd', null, ...value)];

  const compact = document.getElementById('token-short');
  if (compact) {
    getJson('/.well-known/vesuna.json')
      .then(({ ok, body: record }) => {
        const token = record?.token;
        if (!ok || token?.ticker !== 'VESUNA' || typeof token.ca !== 'string' || !ADDRESS.test(token.ca)) return;
        if (record.contracts?.length !== 1 || record.contracts[0] !== token.ca) return;
        const address = token.ca;
        compact.querySelector('code').textContent = `${address.slice(0, 6)}…${address.slice(-4)}`;
        const feedback = compact.querySelector('[role="status"]');
        let timer;
        compact.querySelector('button').onclick = async () => {
          clearTimeout(timer);
          try {
            await navigator.clipboard.writeText(address);
            feedback.textContent = 'Copied';
            timer = setTimeout(() => {
              feedback.textContent = '';
            }, 2200);
          } catch {
            feedback.textContent = 'Copy failed. Open $VESUNA to copy manually.';
          }
        };
        compact.hidden = false;
      })
      .catch(() => {});
    return;
  }

  getJson('/status')
    .then((answer) => answer.ok && setBuild(answer.body.build))
    .catch(() => {});

  async function load() {
    let record;
    try {
      const answer = await getJson('/.well-known/vesuna.json');
      if (!answer.ok) throw new Error('not served');
      record = answer.body;
    } catch {
      state.textContent = 'The token record could not be loaded. Treat every contract address as unconfirmed until this page shows one.';
      return;
    }
    const token = record.token;
    // A record that does not look like an address is shown as no token, never as text to copy.
    if (!token || typeof token.ca !== 'string' || !ADDRESS.test(token.ca) || !/^[A-Z0-9]{2,12}$/.test(token.ticker ?? '')) {
      state.textContent = 'No token is listed. A contract address shown anywhere else under the Vesuna name is not ours.';
      return;
    }
    state.textContent = 'One token is listed. Compare every character of the address before you use it.';
    const copied = el('span', { class: 'copy-state', role: 'status' });
    const copy = el('button', {
      type: 'button',
      class: 'secondary',
      text: 'Copy address',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(token.ca);
          copied.textContent = 'Copied';
        } catch {
          copied.textContent = 'Copy failed. Select the address and copy it by hand.';
        }
      },
    });
    const chart = typeof token.chart === 'string' && token.chart.startsWith('https://') ? token.chart : null;
    put(
      body,
      el(
        'dl',
        { class: 'facts' },
        fact('Ticker', '$' + token.ticker),
        fact('Network', 'Robinhood Chain, chain ID 4663'),
        fact('Contract address', el('code', { class: 'contract', text: token.ca })),
        chart ? fact('Chart', el('a', { href: chart, rel: 'noreferrer', text: new URL(chart).hostname })) : null,
        token.added ? fact('Listed here', utc(token.added)) : null,
      ),
      el('p', { class: 'copy-row' }, copy, copied),
    );
  }
  load();
})();
