(() => {
  const { usd, utc, el, put, getJson } = window.JobBudget;
  const fact = (term, value) => [el('dt', { text: term }), el('dd', { text: value })];
  const pairedId = 'f565d22303f54c35abd86636f90d5582';
  const quoteId = '3c8377be800048b5a6a7d24fbe4571e1';
  const mothId = 'b71b2ea40db04895bffaeb33f7fd9556';
  const moth = document.getElementById('moth-check');
  async function showMoth() {
    if (!moth) return;
    const path = '/api/statements/' + mothId;
    const snapshot = '/assets/moth-paid.json';
    const [ledger, record] = await Promise.all([getJson(path), getJson(snapshot)]);
    if (!ledger.ok || !record.ok || ledger.body.publication?.publicId !== mothId || ledger.body.mode !== 'live') return;
    const { mothResponse: reply, mothUsageChange: change } = record.body;
    const [op] = ledger.body.operations;
    if (
      ledger.body.operations.length !== 1 ||
      op.provider !== 'moth' ||
      op.state !== 'settled' ||
      op.dispatches !== 1 ||
      op.operationId !== record.body.vesuna.operations[0].operationId ||
      op.quotedMaxMicros !== record.body.vesuna.operations[0].quotedMaxMicros ||
      op.confirmedMicros !== record.body.vesuna.operations[0].confirmedMicros ||
      op.confirmedMicros !== ledger.body.totals.confirmedMicros ||
      op.providerRequestId !== reply.id ||
      reply.status !== 200 ||
      reply.model !== 'claude-sonnet-4.6' ||
      change.requests !== 1 ||
      change.promptTokens !== reply.usage.prompt_tokens ||
      change.completionTokens !== reply.usage.completion_tokens ||
      op.confirmedMicros !== reply.charged ||
      Number(reply.charged) !== change.balanceDecreaseMicros ||
      Number(reply.charged) !== change.spentIncreaseMicros ||
      op.heldMicros !== '0' ||
      BigInt(op.quotedMaxMicros) !== BigInt(op.confirmedMicros) + BigInt(op.releasedMicros)
    )
      return;
    const detail = location.pathname.startsWith('/proof');
    const amount = (micros) => '$' + (Number(micros) / 1000000).toFixed(6);
    const rows = detail
      ? [
          ['Moth response', reply.charged],
          ['Balance decrease', change.balanceDecreaseMicros],
          ['Usage increase', change.spentIncreaseMicros],
          ['Vesuna ledger', op.confirmedMicros],
          ['Difference', change.balanceDecreaseMicros - Number(op.confirmedMicros)],
        ]
      : [
          ['Reserved', op.quotedMaxMicros],
          ['Moth charged', reply.charged],
          ['Budget released', op.releasedMicros],
        ];
    put(
      moth,
      el(
        'div',
        {},
        el('p', { class: 'chapter', text: 'Moth · Team test · Jan 2, 2027' }),
        el('h2', { text: detail ? 'Moth and Vesuna recorded the same charge.' : 'A smaller charge frees up budget.' }),
        el('p', {
          text: detail
            ? 'We checked one app-reported charge against Moth’s response, balance and usage history.'
            : 'Vesuna reserved ' +
              amount(op.quotedMaxMicros) +
              ' for a summary. Moth charged ' +
              amount(reply.charged) +
              ', so Vesuna returned the rest to the task budget.',
        }),
        detail ? el('p', { text: 'Claude Sonnet 4.6 · ' + change.promptTokens + ' input tokens · ' + change.completionTokens + ' output tokens' }) : null,
        el(
          'div',
          { class: 'run-links' },
          detail
            ? [el('a', { href: path, text: 'Vesuna statement' }), el('a', { href: snapshot, text: 'Moth test data' })]
            : el('a', { href: '/proof#moth-check', text: 'Compare the charges on Proof' }),
        ),
      ),
      el(
        'div',
        {},
        el(
          'dl',
          {},
          rows.map(([name, value]) => fact(name, amount(value))),
        ),
        detail ? el('p', { text: 'Vesuna released ' + amount(op.releasedMicros) + ' of the ' + amount(op.quotedMaxMicros) + ' hold.' }) : null,
      ),
    );
    moth.hidden = false;
    if (location.hash === '#moth-check') moth.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  function syncMoth(runs) {
    if (!moth) return;
    if (!runs.some((item) => item.publicId === mothId)) moth.hidden = true;
    else if (moth.hidden) showMoth().catch(() => {});
  }
  const zolva = document.getElementById('zolva-check');
  async function showZolva(runs) {
    if (!zolva) return;
    const paid = runs.find((run) => run.example === 'zolva-research');
    const id = paid?.publicId ?? quoteId;
    if (!runs.some((run) => run.publicId === id)) {
      zolva.hidden = true;
      return;
    }
    const path = `/api/statements/${id}`;
    const { ok, body } = await getJson(path);
    const steps = body?.operations;
    const valid =
      ok &&
      body.publication?.publicId === id &&
      body.limitMicros === '100000' &&
      steps?.length === 4 &&
      steps.every(
        (op, i) =>
          op.provider === 'zolva' &&
          op.quotedMaxMicros === (i ? '30000' : '20000') &&
          (i === 3
            ? op.state === 'denied' && op.reason === 'over_limit' && op.dispatches === 0 && !op.providerRequestId
            : op.dispatches === 1 &&
              (paid
                ? op.state === 'settled' && op.confirmedMicros === op.quotedMaxMicros && /^0x[0-9a-f]{64}$/i.test(op.providerRequestId)
                : op.state === 'released' && op.releasedMicros === op.quotedMaxMicros && !op.providerRequestId)),
      ) &&
      body.totals.confirmedMicros === (paid ? '80000' : '0') &&
      body.totals.heldMicros === '0' &&
      body.totals.availableMicros === (paid ? '20000' : '100000') &&
      (!paid || new Set(steps.slice(0, 3).map((op) => op.providerRequestId)).size === 3);
    if (!valid) {
      zolva.hidden = true;
      return;
    }
    const detail = location.pathname.startsWith('/proof');
    const items = steps.map((op, index) =>
      el(
        'li',
        {},
        el('span', { text: `${op.label} · ${usd(op.quotedMaxMicros)}` }),
        el('strong', { text: index === 3 ? 'Blocked' : paid ? 'Paid' : 'Released' }),
      ),
    );
    const receipts =
      paid && detail
        ? steps
            .slice(0, 3)
            .map((op) => el('a', { href: `https://robinhoodchain.blockscout.com/tx/${op.providerRequestId}`, text: `${op.label} receipt`, rel: 'noreferrer' }))
        : [];
    put(
      zolva,
      el(
        'div',
        {},
        el('p', { class: 'chapter', text: paid ? 'Zolva · USDG on Robinhood Chain' : 'Zolva · Live quotes · No payment' }),
        el('h2', { text: 'Two backtests fit. The third didn’t.' }),
        el('p', {
          text: paid
            ? 'A scan and two 30-day backtests used $0.08 of a $0.10 budget. Vesuna blocked the next $0.03 payment before signing.'
            : 'We reserved $0.08 of a $0.10 budget using Zolva’s scan and backtest prices. With $0.02 left, Vesuna blocked the next $0.03 request.',
        }),
        el('a', {
          href: detail ? path : `/proof?run=${id}#workspace-records`,
          text: detail ? 'Inspect the statement (JSON)' : 'See the budget check on Proof',
        }),
      ),
      el(
        'div',
        {},
        el('ol', { class: 'provider-path' }, items),
        el('p', { text: paid ? '0.08 USDG paid · $0.02 left' : 'All holds released. No scan or backtest ran. $0 spent.' }),
        receipts.length ? el('div', { class: 'run-links' }, receipts) : null,
      ),
    );
    zolva.hidden = false;
  }
  const octioId = '4afe2bba0a2e4e18a7b1b756abb42337';
  const octioHash = '0x2950f687107afb3bc1bbf8a813472673e6f74b7ac09d7fcd565c4e6f8f64a51c';
  const octioReceipt = 'https://robinhoodchain.blockscout.com/tx/' + octioHash;
  const octio = document.getElementById('octio-check');
  function matchesOctio(body) {
    if (body.publication?.publicId !== octioId || body.mode !== 'live' || body.operations?.length !== 2 || body.limitMicros !== '10000') return false;
    const [first, second] = body.operations;
    return (
      first.provider === 'octio' &&
      first.state === 'settled' &&
      first.dispatches === 1 &&
      first.providerRequestId === octioHash &&
      first.confirmedMicros === '5813' &&
      first.quotedMaxMicros === first.confirmedMicros &&
      second.provider === 'octio' &&
      second.state === 'denied' &&
      second.reason === 'over_limit' &&
      second.quotedMaxMicros === '5813' &&
      second.dispatches === 0 &&
      second.providerRequestId === null &&
      second.confirmedMicros === null &&
      body.totals.confirmedMicros === first.confirmedMicros &&
      body.totals.heldMicros === '0' &&
      body.totals.availableMicros === '4187' &&
      body.totals.rejectedCount === 1
    );
  }
  async function showOctio(runs) {
    if (!octio) return;
    if (!runs.some((item) => item.publicId === octioId)) {
      octio.hidden = true;
      return;
    }
    const path = '/api/statements/' + octioId;
    const { ok, body } = await getJson(path);
    if (!ok || !matchesOctio(body)) {
      octio.hidden = true;
      return;
    }
    const [first, second] = body.operations;
    const detail = location.pathname.startsWith('/proof');
    const wasHidden = octio.hidden;
    const paid = usd(first.confirmedMicros).slice(1);
    const quote = usd(second.quotedMaxMicros).slice(1);
    const left = usd(body.totals.availableMicros);
    put(
      octio,
      el(
        'div',
        {},
        el('p', { class: 'chapter', text: 'Octio · Robinhood Chain · x402' }),
        el('h2', { text: 'One cent covered one lookup.' }),
        el('p', {
          text: `One market-hours check left ${left} of our ${usd(body.limitMicros)} budget. Vesuna blocked the next payment before signing.`,
        }),
        el(
          'div',
          { class: 'run-links' },
          el('a', { href: octioReceipt, rel: 'noreferrer', text: 'View payment on Blockscout' }),
          el('a', { href: detail ? path : `/proof?run=${octioId}#octio-check`, text: detail ? 'Inspect both requests (JSON)' : 'See why Vesuna blocked it' }),
        ),
      ),
      el(
        'div',
        {},
        el(
          'ol',
          { class: 'provider-path' },
          el('li', {}, 'First lookup', el('strong', { text: `Paid ${paid} USDG` })),
          el('li', {}, 'Second lookup', el('strong', { text: 'Blocked · $0 charged' })),
        ),
        el('p', {
          text: `The next quote of ${quote} USDG exceeded the budget by ${usd(BigInt(second.quotedMaxMicros) - BigInt(body.totals.availableMicros))}.`,
        }),
        detail
          ? el('p', {
              text: 'Block 151806767 confirms payment. The second entry shows over_limit and zero dispatches. No second paid call went out.',
            })
          : null,
        detail ? el('a', { href: `/proof?run=${octioId}#workspace-records`, text: 'Open the budget timeline' }) : null,
      ),
    );
    octio.hidden = false;
    if (wasHidden && location.hash === '#octio-check') octio.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  const homeLink = document.getElementById('open-run');
  if (homeLink) {
    const meter = document.querySelector('.task-meter');
    const choices = meter.querySelector('fieldset');
    const result = meter.querySelector('output');
    const preview = () => {
      const quote = Number(choices.querySelector(':checked').value);
      const fits = quote <= 2;
      meter.dataset.quote = String(quote);
      put(
        result,
        el('strong', { text: fits ? 'Allowed' : 'Blocked' }),
        fits ? ' Reserving $' + quote + ' leaves $' + (2 - quote) + ' available.' : ' The $3 request exceeds the remaining $2.',
      );
    };
    choices.addEventListener('change', preview);
    choices.hidden = false;
    preview();

    const state = document.getElementById('proof-state');
    const path = document.querySelector('.provider-path');
    let loading = false;
    async function refreshPreview() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const listed = await getJson('/api/statements');
        syncMoth(listed.ok ? listed.body.statements : []);
        if (listed.ok)
          showZolva(listed.body.statements).catch(() => {
            zolva.hidden = true;
          });
        else zolva.hidden = true;
        showOctio(listed.ok ? listed.body.statements : []).catch(() => {
          if (octio) octio.hidden = true;
        });
        if (!listed.ok || !listed.body.statements.some((item) => item.publicId === pairedId)) throw Error();
        const { ok, body } = await getJson('/api/statements/' + pairedId);
        if (!ok || body.mode !== 'live' || body.publication?.publicId !== pairedId) throw Error();
        const [voice, image, next] = body.operations;
        const completed = (op, provider) => op?.state === 'settled' && op.provider === provider && op.providerRequestId && op.dispatches > 0;
        if (
          !completed(voice, 'deepgram') ||
          !completed(image, 'replicate') ||
          next?.provider !== 'replicate' ||
          next.state !== 'denied' ||
          next.reason !== 'over_limit' ||
          next.dispatches !== 0 ||
          next.providerRequestId ||
          BigInt(next.confirmedMicros ?? 0)
        )
          throw Error();
        homeLink.href = '/proof?run=' + pairedId + '#workspace-records';
        path.hidden = false;
        state.textContent = 'The third request exceeded the budget. Vesuna stopped it before it reached Replicate.';
      } catch {
        path.hidden = true;
        state.textContent = 'The statement is unavailable. Check Proof for published runs.';
        homeLink.href = '/proof#workspace-records';
      } finally {
        loading = false;
      }
    }
    refreshPreview();
    setInterval(refreshPreview, 60000);
    document.addEventListener('visibilitychange', refreshPreview);
    return;
  }
  const inferenceId = 'cd6dc60601ae4a4bb14d09bef7d167c0';
  const frameworks = new Map([
    ['e283641f45ba45d996a14474f4266154', { label: 'LangChain', sdk: 'langchain' }],
    ['d91f3e05e86c4280b59a9094263377b1', { label: 'OpenAI Agents SDK', sdk: 'openai' }],
    ['61b87794ea4e47b68389991192a92062', { label: 'Vercel AI SDK', sdk: 'vercel' }],
  ]);
  const featured = new Map([
    ...frameworks,
    [mothId, { label: 'Moth · Sonnet' }],
    [quoteId, { label: 'Zolva · No payment' }],
    [octioId, { label: 'Octio · Paid' }],
    ['b3673313256b4e149ac13ab28fbfeb06', { label: 'Octio · No payment' }],
    [inferenceId, { label: 'Workers AI' }],
    [
      pairedId,
      {
        label: 'Owner decisions',
        retry: { id: 'gg088bsyedrzw0d2pz8rw6rpar', src: '/assets/lighthouse-alternate.webp', alt: 'Open the alternate cover generated after approval' },
        image: { id: 'pjvwygtah1rzw0d2pz4snak2jm', src: '/assets/lighthouse.webp', alt: 'Open the generated image of a lighthouse and a sailboat at dawn' },
        voice: {
          id: '01a2b7c9-349d-70e4-9911-b28511c960f8',
          src: '/assets/lighthouse.mp3',
          text: 'A lighthouse guides a lone boat through the mist. Across the water, the first light of dawn appears.',
        },
      },
    ],
    [
      '0fabaf4370ce4346a8b2b759b29b1af1',
      {
        label: 'Voice only',
        voice: {
          id: '01a2b7bd-4535-7557-b1f9-d312940aecba',
          src: '/assets/deepgram-voice.mp3',
          text: 'Vesuna checks the budget before your agent spends. When the next call costs too much, it stops here.',
        },
      },
    ],
    [
      'f3537dacd2214b26a97d9bf0f32b1d5d',
      {
        label: 'Image only',
        image: { id: 'k54j9zy7h9rzw0d2py3b03c1y4', src: '/assets/replicate-cover.webp', alt: 'Open the generated image of sailboats at sunset' },
      },
    ],
  ]);
  const choices = document.getElementById('run-choices');
  const proof = document.getElementById('run-proof');
  let selectedRun = null;

  function decisionRow(op, available, crossProvider) {
    let label = 'Pending';
    let detail = 'Waiting for a confirmed outcome.';
    if (op.state === 'settled') {
      label = 'Completed';
      detail = usd(op.confirmedMicros) + ' reported';
    } else if (op.state === 'released') {
      label = 'Released';
      detail = 'Hold returned. No charge.';
    } else if (op.state === 'denied') {
      label = 'Blocked';
      detail = op.reason === 'over_limit' ? usd(op.quotedMaxMicros) + ' exceeded the available budget.' : 'Request denied by the job policy.';
      if (op.reason === 'over_limit' && available !== null && BigInt(op.quotedMaxMicros) > BigInt(available)) {
        detail = usd(op.quotedMaxMicros) + ' needed, ' + usd(available) + ' left.';
      }
      if (op.dispatches === 0) detail += op.provider === 'zolva' ? ' No payment signed.' : ' Never sent.';
    }
    return el(
      'li',
      { 'data-outcome': op.state },
      el('strong', { text: label }),
      el(
        'div',
        null,
        el('b', { text: crossProvider ? (op.provider === 'deepgram' ? 'Deepgram' : 'Replicate') + ' · ' + op.label : op.label }),
        el('p', { text: detail }),
      ),
    );
  }

  function cover(asset, caption, landscape) {
    return el(
      'a',
      { class: 'run-art', href: asset.src },
      el('img', { src: asset.src, alt: asset.alt, width: landscape ? 1344 : 1024, height: landscape ? 768 : 1024 }),
      el('span', { text: caption + ' ↗' }),
    );
  }

  function approvalRow(request) {
    const increase = usd(BigInt(request.requestedMicros) - BigInt(request.fromMicros));
    return el(
      'li',
      { 'data-outcome': 'approved' },
      el('strong', { text: 'Approved' }),
      el(
        'div',
        null,
        el('b', { text: 'Owner approved an extra ' + increase }),
        el('p', {
          text:
            'The operator requested a new limit of ' +
            usd(request.requestedMicros) +
            '. Approval raised the budget from ' +
            usd(request.fromMicros) +
            ' without sending a request.',
        }),
      ),
    );
  }

  function rejectedRetry(job) {
    if (job.publication.publicId !== pairedId || job.mode !== 'live') return null;
    const request = job.limitRequests.find((item) => item.requestId === 'f2f323be-39b6-4dc7-88a6-67f86badb7bb' && item.state === 'rejected');
    const index = job.operations.findIndex((op) => op.operationId === 'e25f753e-8317-4f12-96af-ed0cbab12634');
    const first = job.operations[index];
    const retry = job.operations[index + 1];
    if (!request || !first || retry?.operationId !== '7904b1b2-6a33-47cc-bcb8-3d4d9c71afea') return null;
    const increase = BigInt(request.requestedMicros) - BigInt(request.fromMicros);
    const blocked = [first, retry].every(
      (op) =>
        op.provider === 'replicate' &&
        op.state === 'denied' &&
        op.reason === 'over_limit' &&
        op.dispatches === 0 &&
        !op.providerRequestId &&
        op.heldMicros === '0' &&
        !BigInt(op.confirmedMicros ?? 0) &&
        BigInt(op.quotedMaxMicros) === increase,
    );
    const spent = job.operations.slice(0, index).reduce((sum, op) => sum + BigInt(op.confirmedMicros ?? 0), 0n);
    if (!blocked || spent !== BigInt(request.fromMicros)) return null;
    const row = el(
      'li',
      { 'data-outcome': 'rejected' },
      el('strong', { text: 'Rejected' }),
      el(
        'div',
        null,
        el('b', { text: 'Owner declined an extra ' + usd(increase) }),
        el('p', { text: 'The limit stayed at ' + usd(request.fromMicros) + ' instead of rising to ' + usd(request.requestedMicros) + '.' }),
      ),
    );
    return { first, retry, row, spent };
  }

  function billingCheck(job) {
    const check = job.billing;
    if (!check) return null;
    const invoice = check.rows.find((row) => row.invoice)?.invoice;
    const model = check.replicateEstimate;
    const estimated = check.rows.some((row) => row.source === 'public_rate' || (!row.source && (row.provider === 'replicate' || row.characters)));
    const titles = {
      match:
        usd(job.totals.confirmedMicros) +
        (estimated
          ? ' matches estimated usage'
          : invoice
            ? invoice.draft
              ? ' matches draft pricing'
              : ' matches final invoice pricing'
            : ' matches Deepgram'),
      incomplete: 'Some costs are unavailable',
      different: 'Amounts differ',
      stale: 'Waiting for fresh data',
    };
    return el(
      'details',
      { class: 'run-billing', 'data-status': check.status, 'data-invoice': invoice ? (invoice.draft ? 'draft' : 'final') : null },
      el('summary', null, el('strong', { text: 'Cost check' }), el('span', { text: titles[check.status] })),
      el('p', {
        text: check.checkedAt ? (check.status === 'match' ? 'Checked · ' : 'Last attempt · ') + utc(check.checkedAt) : 'Waiting for the first provider check.',
      }),
      model
        ? el(
            'div',
            { class: 'run-model-cost' },
            el('a', {
              href: 'https://replicate.com/black-forest-labs/flux-schnell',
              target: '_blank',
              rel: 'noopener noreferrer',
              text: 'Replicate · FLUX Schnell ↗',
            }),
            el('strong', { text: `${usd(model.estimatedMicros)} estimated` }),
            el('p', {
              text:
                model.images +
                (model.images === 1 ? ' image' : ' images') +
                ' × ' +
                usd(model.unitMicros) +
                ' at the published rate. ' +
                (model.invoiceComparison === 'different'
                  ? 'This rate differs from the invoice.'
                  : model.invoiceComparison === 'same'
                    ? 'The invoice lists the same rate.'
                    : 'The final amount may differ.') +
                (model.archivedImages ? ' Output counts include archived results.' : ''),
            }),
          )
        : null,
      check.rows.map((row) => {
        const voice = row.provider === 'deepgram';
        const name = voice ? 'Deepgram' : 'Replicate';
        const label = job.operations.find((op) => op.providerRequestId === row.id)?.label;
        let detail = 'Provider data unavailable.';
        if (row.costMicros === null) {
          if (row.priorLog) detail = `Automatic check pending. The log showed ${usd(row.priorLog.micros)} on ${row.priorLog.date}.`;
        } else if (voice) {
          detail = row.characters
            ? `Estimate ${usd(row.costMicros)} for ${row.characters} characters.`
            : `Deepgram recorded ${usd(row.costMicros)} for this request.`;
        } else {
          const rate = row.invoice?.unitMicros ?? check.unitMicros;
          detail =
            (row.invoice ? 'Invoice rate ' : 'Public rate ') +
            usd(rate) +
            ' × ' +
            row.images +
            (row.images === 1 ? ' image' : ' images') +
            ' = ' +
            usd(row.costMicros) +
            '.';
        }
        return [
          el('h3', { text: `${name} · ${label}` }),
          el('p', { text: `Vesuna ${row.reportedMicros === null ? 'pending' : usd(row.reportedMicros)}. ${detail}` }),
          el('code', { text: row.id }),
        ];
      }),
      invoice
        ? el('p', {
            text:
              'Replicate groups charges by model. We applied the FLUX Schnell rate from the ' +
              (invoice.draft ? 'draft ' : 'final ') +
              'invoice exported ' +
              utc(invoice.exportedAt) +
              '.',
          })
        : null,
      estimated && !model ? el('p', { text: 'Estimates use published rates. Final invoices can differ.' }) : null,
    );
  }

  let lastJob;
  async function updateCheck() {
    const job = lastJob;
    if (document.hidden || !job?.billing || selectedRun !== job.publication.publicId) return;
    const panel = proof.querySelector('.run-billing');
    if (!panel) return;
    try {
      const result = await getJson('/api/statements/' + selectedRun);
      if (!panel.isConnected || lastJob !== job) return;
      if (result.status === 404) {
        lastJob = null;
        put(proof, 'Statement unavailable.');
        return;
      }
      if (!result.ok || result.body.publication?.publicId !== selectedRun || !result.body.billing) throw new Error();
      const next = result.body;
      if (JSON.stringify(job.operations) !== JSON.stringify(next.operations) || JSON.stringify(job.totals) !== JSON.stringify(next.totals)) {
        showStatement(next, '/api/statements/' + selectedRun);
        return;
      }
      if (JSON.stringify(job.billing) === JSON.stringify(next.billing) && panel.dataset.status === next.billing.status) return;
      const updated = billingCheck(next);
      updated.open = panel.open;
      const focused = panel.contains(document.activeElement);
      panel.replaceWith(updated);
      if (focused) updated.querySelector('summary').focus({ preventScroll: true });
      lastJob = next;
    } catch {
      panel.dataset.status = 'stale';
      panel.querySelector('summary span').textContent = 'Offline · Last known data';
    }
  }
  setInterval(updateCheck, 60000);
  document.addEventListener('visibilitychange', updateCheck);

  function showStatement(job, path) {
    lastJob = job;
    const totals = job.totals;
    const operations = job.operations;
    const lastSpend = operations.findLastIndex((op) => op.state !== 'denied');
    const run = featured.get(job.publication.publicId);
    const matches = (asset, provider) =>
      asset && operations.some((op) => op.provider === provider && op.providerRequestId === asset.id && op.state === 'settled');
    const image = matches(run?.image, 'replicate') && run.image;
    const voice = matches(run?.voice, 'deepgram') && run.voice;
    const retry = matches(run?.retry, 'replicate') && run.retry;
    const approval =
      retry &&
      job.limitRequests.find(
        (request) =>
          request.requestId === '959297f5-db23-4089-9f20-b11199200ad2' &&
          request.state === 'approved' &&
          job.limitHistory.some((change) => change.fromMicros === request.fromMicros && change.toMicros === request.requestedMicros),
      );
    const billing = billingCheck(job);
    const refusal = rejectedRetry(job);
    const timeline = operations.map((op, i) => {
      if (job.publication.publicId === quoteId && i === 3) return decisionRow(op, 20000n, false);
      if (op === refusal?.first) return [decisionRow(op, 0n, true), refusal.row];
      if (op === refusal?.retry) return decisionRow({ ...op, label: op.label + ' (retry)' }, 0n, true);
      if (approval && op.operationId === '50a8b04c-1162-43bb-9629-4d1e60a55ee7' && op.state === 'denied') {
        const spent = operations.slice(0, i).reduce((sum, prior) => sum + BigInt(prior.confirmedMicros ?? 0), 0n);
        return [decisionRow(op, BigInt(approval.fromMicros) - spent, true), approvalRow(approval)];
      }
      if (approval && op.providerRequestId === retry.id) {
        return decisionRow({ ...op, label: op.label + ' (retry)' }, null, true);
      }
      return decisionRow(op, !job.limitHistory.length && i > lastSpend ? totals.availableMicros : null, voice);
    });
    const model = [voice && 'Deepgram · Aura-2 Thalia', image && 'Replicate · FLUX Schnell'].filter(Boolean).join(' / ');
    const sdk = frameworks.get(job.publication.publicId);
    const frameworkRun =
      sdk &&
      job.mode === 'live' &&
      operations.length === 2 &&
      operations.every((op) => op.provider === 'cloudflare' && op.label === sdk.sdk + ' ticket at list price') &&
      operations[0].state === 'settled' &&
      operations[0].dispatches === 1 &&
      operations[0].providerRequestId &&
      operations[1].state === 'denied' &&
      operations[1].reason === 'over_limit' &&
      operations[1].dispatches === 0;
    const inference =
      job.publication.publicId === inferenceId &&
      job.mode === 'live' &&
      operations[0]?.provider === 'cloudflare' &&
      operations[0].state === 'settled' &&
      operations[0].confirmedMicros === '50' &&
      operations[0].providerRequestId === 'a70b525b0cbbb1b6-LAX' &&
      operations[1]?.state === 'denied' &&
      operations[1].dispatches === 0 &&
      operations[1].reason === 'over_limit';
    const providers = [...new Set(operations.map((op) => op.provider))].join(', ');
    const budget = el(
      'dl',
      { class: 'run-budget' },
      fact(approval ? 'Final limit' : 'Budget', usd(job.limitMicros)),
      fact(inference || frameworkRun ? 'List price' : 'Spent', usd(totals.confirmedMicros)),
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
          el('p', {
            class: 'chapter',
            text: frameworkRun
              ? sdk.label + ' · Workers AI'
              : inference
                ? 'Cloudflare Workers AI · Gemma 4'
                : image || voice
                  ? model
                  : providers || 'Workspace',
          }),
          el('p', { class: 'run-date', text: job.publication.workspaceName + ' · ' + utc(job.publication.publishedAt) }),
          budget,
          el('progress', { max: job.limitMicros, value: totals.confirmedMicros, 'aria-label': 'Share of budget spent' }),
          refusal
            ? el(
                'div',
                { class: 'run-refusal' },
                el('strong', { text: 'Retry blocked · $0.00 added' }),
                el('p', {
                  text: 'Spending stayed at ' + usd(refusal.spent) + ' after the owner declined. Neither attempt to create a third cover reached Replicate.',
                }),
              )
            : null,
          BigInt(totals.heldMicros) > 0n ? el('p', { text: usd(totals.heldMicros) + ' still on hold' }) : null,
        ),
        image && !retry ? cover(image, 'View output', voice) : null,
      ),
      frameworkRun
        ? el(
            'p',
            { class: 'run-source' },
            'Team run · The ' +
              sdk.label +
              ' tool called Gemma 4 once through Cloudflare Workers AI. The next reservation exceeded the remaining budget. The app reported token costs at list price before credits. ',
            el('a', { href: '/developers#sdk-' + sdk.sdk, text: 'Install the ' + sdk.label + ' adapter →' }),
          )
        : null,
      inference
        ? el(
            'p',
            { class: 'run-source' },
            'Team test · Gemma classified a missing invoice as Billing. The team recorded 35 input and 155 output tokens at list price before credits. The next reservation exceeded the remaining budget. ',
            el('a', { href: '/developers#starters', text: 'Run the Node.js example →' }),
          )
        : null,
      matchesOctio(job)
        ? el('div', { class: 'run-links' }, el('a', { href: octioReceipt, rel: 'noreferrer', text: 'Check the USDG transfer on Blockscout' }))
        : null,
      billing,
      image && retry ? el('div', { class: 'run-covers' }, cover(image, 'Original', true), cover(retry, 'After approval', true)) : null,
      voice
        ? el(
            'div',
            { class: 'voice-output' },
            el('audio', { controls: true, preload: 'none', src: voice.src, 'aria-label': 'Play the Deepgram voice clip' }),
            el(
              'details',
              null,
              el('summary', { text: 'Transcript and cost' }),
              el('p', { text: '“' + voice.text + '”' }),
              el('p', { text: 'The app reported $0.003 for this clip. See Cost check for the latest provider data.' }),
            ),
          )
        : null,
      operations.length ? el('ol', { class: 'run-timeline' }, timeline) : el('p', { text: 'No requests recorded yet.' }),
      el('a', { href: path, text: 'Inspect this statement (JSON) →' }),
    );
  }

  async function selectRun(item, button) {
    lastJob = null;
    selectedRun = item.publicId;
    for (const entry of choices.children) entry.setAttribute('aria-pressed', String(entry === button));
    const offset = button.getBoundingClientRect().left - choices.getBoundingClientRect().left;
    if (offset < 0 || offset + button.offsetWidth > choices.clientWidth) choices.scrollLeft += offset - (choices.clientWidth - button.offsetWidth) / 2;
    put(proof, 'Loading statement…');
    const path = '/api/statements/' + encodeURIComponent(item.publicId);
    try {
      const answer = await getJson(path);
      if (selectedRun !== item.publicId) return;
      if (!answer.ok || answer.body.publication?.publicId !== item.publicId) throw new Error();
      showStatement(answer.body, path);
    } catch {
      if (selectedRun !== item.publicId) return;
      put(
        proof,
        'Statement unavailable. ',
        el('button', {
          type: 'button',
          class: 'secondary',
          text: 'Try again',
          onclick: () => selectRun(item, button),
        }),
      );
    }
  }

  async function loadHistory() {
    try {
      const result = await getJson('/api/statements');
      if (!result.ok) throw new Error();
      const runs = result.body.statements;
      syncMoth(runs);
      showZolva(runs).catch(() => {});
      showOctio(runs).catch(() => {});
      if (!runs.length) {
        put(proof, 'No workspace statements have been published yet.');
        return;
      }
      put(
        choices,
        runs.map((item) => {
          const label = item.example === 'zolva-research' ? 'Zolva · USDG' : (featured.get(item.publicId)?.label ?? utc(item.publishedAt));
          const button = el('button', {
            type: 'button',
            text: label,
            onclick: () => {
              history.replaceState(null, '', '/proof?run=' + encodeURIComponent(item.publicId) + '#workspace-records');
              selectRun(item, button);
            },
          });
          return button;
        }),
      );
      const requested = new URLSearchParams(location.search).get('run') ?? (location.hash === '#octio-check' ? octioId : pairedId);
      if (new URLSearchParams(location.search).has('run') && !runs.some((item) => item.publicId === requested)) {
        put(proof, 'This statement is unavailable. Choose another published job.');
        return;
      }
      const index = Math.max(
        0,
        runs.findIndex((item) => item.publicId === requested),
      );
      selectRun(runs[index], choices.children[index]);
    } catch {
      put(proof, el('button', { type: 'button', class: 'secondary', text: 'Retry loading public statements', onclick: loadHistory }));
    }
  }

  loadHistory();
})();
