// Workspace console: sign in with a token, then run jobs through the same HTTP routes an agent's code uses.
(() => {
  const { el, put, usd, utc, setBuild } = window.JobBudget;
  const $ = (id) => document.getElementById(id);

  const STORE = 'vesuna.console.token';
  const CALLER_REPORTED = 'caller-reported';
  const MICROS = 1000000n;

  // The token lives here and in sessionStorage. It never goes into the address or into localStorage.
  let token = null;
  let workspace = null;
  let jobs = [];
  let openJobId = null;
  let statement = null;
  let signUpOpen = true;
  // A wallet session, when there is one: the account, its CSRF token and the workspaces linked to it.
  let wallet = null;
  let walletEnabled = false;
  // Set while a workspace is open through the wallet session, with no token in this tab.
  let walletWorkspace = null;
  const WALLET_STORE = 'vesuna.console.walletWorkspace';
  // Tokens from the one-time reveal. Cleared as soon as the reveal closes.
  let fresh = null;

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  /** A problem with one field: the message goes to the form's alert and focus goes to the field. */
  class FieldError extends Error {
    constructor(field, message) {
      super(message);
      this.field = field;
    }
  }

  function remember(value) {
    token = value;
    try {
      if (value) sessionStorage.setItem(STORE, value);
      else sessionStorage.removeItem(STORE);
    } catch {
      // Storage can be switched off. The token then lasts until the page reloads.
    }
  }

  function remembered() {
    try {
      return sessionStorage.getItem(STORE);
    } catch {
      return null;
    }
  }

  async function send(method, path, body, extra) {
    const headers = { accept: 'application/json', ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    // The wallet session is a cookie, and the server takes it only together with this header.
    if (wallet) headers['x-csrf-token'] = wallet.csrfToken;
    if (!token && wallet && walletWorkspace) headers['x-workspace-id'] = walletWorkspace;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      throw new ApiError(0, 'no_answer', 'The server did not answer. Check your connection and try again.');
    }
    return response;
  }

  async function api(method, path, body, extra) {
    const response = await send(method, path, body, extra);
    let data = null;
    try {
      data = await response.json();
    } catch {
      // A reply without JSON is handled below as an error or an empty result.
    }
    if (!response.ok) {
      throw new ApiError(response.status, data?.error?.code ?? 'http_error', data?.error?.message ?? `The server answered with HTTP ${response.status}.`);
    }
    return data;
  }

  /** "0.50" to "500000". String and BigInt only, so no amount is rounded on the way. */
  function toMicros(field) {
    const text = field.value.trim().replace(/^\$\s*/, '');
    if (text === '') throw new FieldError(field, 'Enter an amount in dollars, for example 0.50.');
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(text)) throw new FieldError(field, 'Use digits and one decimal point, for example 0.50.');
    const [whole, fraction = ''] = text.split('.');
    if (fraction.length > 6) throw new FieldError(field, 'Use at most 6 decimal places.');
    if (whole.length > 12) throw new FieldError(field, 'That amount is too large.');
    return (BigInt(whole || '0') * MICROS + BigInt(fraction.padEnd(6, '0'))).toString();
  }

  function required(field, message, min = 1) {
    const text = field.value.trim();
    if (text.length < min) throw new FieldError(field, message);
    return text;
  }

  function announce(text) {
    const live = $('console-live');
    live.textContent = '';
    // A changed node is announced. The same sentence twice in a row would otherwise stay silent.
    requestAnimationFrame(() => {
      live.textContent = text;
    });
  }

  function focusOn(node) {
    node.focus({ preventScroll: false });
  }

  /**
   * Runs one action: the button is off while it runs, a failure lands in the alert beside the form,
   * and a token the server no longer accepts ends the session.
   */
  async function act(button, alert, task) {
    if (button.disabled) return;
    const hadFocus = document.activeElement === button;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    alert.textContent = '';
    try {
      await task();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && workspace && walletWorkspace) {
        wallet = null;
        signOut('Your wallet session has ended. Sign in with the wallet again to continue.');
        return;
      }
      if (error instanceof ApiError && error.status === 401 && workspace) {
        signOut('The server no longer accepts this token. It may have been replaced. Paste the current one to continue.');
        return;
      }
      alert.textContent = error instanceof ApiError || error instanceof FieldError ? error.message : 'Something went wrong on this page. Reload and try again.';
      if (error instanceof FieldError) {
        error.field.setAttribute('aria-invalid', 'true');
        error.field.focus();
      }
      if (!(error instanceof ApiError) && !(error instanceof FieldError)) console.error(error);
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (hadFocus && button.isConnected && !button.closest('[hidden]') && document.activeElement === document.body) button.focus();
    }
  }

  function onSubmit(formId, alertId, task) {
    const form = $(formId);
    const alert = $(alertId);
    const button = form.querySelector('[type=submit]');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      for (const field of form.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
      act(button, alert, () => task(form));
    });
    form.addEventListener('input', (event) => event.target.removeAttribute('aria-invalid'));
  }

  async function copyFrom(button) {
    const source = $(button.dataset.copy);
    const rest = button.textContent;
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = 'Copied';
      announce(`Copied the ${button.dataset.copyName}.`);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      button.textContent = 'Selected, press copy';
      announce(`Selected the ${button.dataset.copyName}. Copy it with your keyboard.`);
    }
    setTimeout(() => {
      button.textContent = rest;
    }, 2200);
  }
  for (const button of document.querySelectorAll('[data-copy]')) button.addEventListener('click', () => copyFrom(button));

  // Views

  function show(view) {
    $('signed-out').hidden = view !== 'out';
    $('signed-in').hidden = view === 'out' || view === 'none';
    $('jobs-view').hidden = view !== 'jobs';
    $('job-view').hidden = view !== 'job';
    // A signed-in wallet or an open workspace gets the dashboard: the site header and footer step aside.
    const open = view === 'jobs' || view === 'job';
    const home = view === 'out' && wallet !== null;
    if (home) {
      setPane('workspaces');
      $('dash-name').textContent = short(wallet.address);
      $('dash-who').textContent = 'Wallet';
      $('sign-out').textContent = 'Sign out';
    } else if (open && (!document.body.classList.contains('dash') || document.body.dataset.pane === 'workspaces')) setPane('overview');
    document.body.classList.toggle('dash', open || home);
    if (!open && !home) delete document.body.dataset.pane;
    $('dash-home').hidden = wallet === null;
  }

  // The dashboard shows one pane at a time. Each section says which pane it belongs to.
  const PANE_TITLE = {
    workspaces: 'wallet-title',
    overview: 'overview-title',
    jobs: 'jobs-title',
    new: 'new-job-title',
    access: 'wallet-link-title',
    code: 'code-title',
  };

  function setPane(name) {
    document.body.dataset.pane = name;
    for (const button of document.querySelectorAll('#dash-nav [data-go]')) {
      if (button.dataset.go === name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
  }

  for (const button of document.querySelectorAll('[data-go]'))
    button.addEventListener('click', () => {
      const name = button.dataset.go;
      if (name === 'workspaces') {
        // The list of workspaces is where a wallet lands after leaving one.
        if (workspace) signOut();
        return;
      }
      if (openJobId !== null) closeJob();
      setPane(name);
      window.scrollTo(0, 0);
      const title = $(PANE_TITLE[name]);
      focusOn(title && !title.closest('[hidden]') ? title : $('token-admin-title'));
    });

  function setState(text, retry = false) {
    $('console-state').textContent = text;
    $('console-state').hidden = text === '';
    $('boot-retry-row').hidden = !retry;
  }

  function showSignedOut(message) {
    show('out');
    setState(message ?? '');
    $('create-part').hidden = !signUpOpen || fresh !== null;
    $('signup-closed').hidden = signUpOpen;
    $('new-tokens').hidden = fresh === null;
    renderWallet();
  }

  function clearReveal() {
    fresh = null;
    $('owner-token').textContent = '';
    $('operator-token').textContent = '';
    $('replaced-token').textContent = '';
    $('replaced').hidden = true;
    $('new-tokens').hidden = true;
  }

  function signOut(message) {
    const viaWallet = walletWorkspace !== null;
    setWalletWorkspace(null);
    remember(null);
    workspace = null;
    jobs = [];
    statement = null;
    openJobId = null;
    clearReveal();
    put($('jobs-body'));
    put($('statement-body'));
    for (const id of ['workspace-facts', 'job-facts', 'limit-history', 'limit-requests']) put($(id));
    for (const id of ['job-notice', 'check-verdict', 'check-detail']) $(id).textContent = '';
    $('workspace-title').textContent = 'Workspace';
    $('overview-title').textContent = 'Overview';
    $('job-title').textContent = 'Job';
    for (const form of document.querySelectorAll('.console form')) form.reset();
    $('token-input').type = 'password';
    $('token-toggle').textContent = 'Show';
    $('token-toggle').setAttribute('aria-pressed', 'false');
    for (const alert of document.querySelectorAll('.console .form-error')) alert.textContent = '';
    $('check-answer').hidden = true;
    updateCodeJobs();
    const said =
      message ??
      (viaWallet
        ? 'You left the workspace. Your wallet is still signed in.'
        : wallet
          ? 'You left the workspace. This tab has forgotten its token. Your wallet is still signed in.'
          : 'You are signed out. This tab has forgotten the token.');
    showSignedOut(said);
    announce(said);
    focusOn($('open-title'));
  }

  const ROLE = {
    owner: 'Owner: can raise limits, cancel jobs and replace tokens',
    operator: 'Operator: can create jobs, check requests and ask for a higher limit',
  };

  function renderWorkspace() {
    $('workspace-title').textContent = 'Workspace';
    $('dash-name').textContent = workspace.name;
    $('overview-title').textContent = workspace.name;
    $('dash-role').textContent = workspace.role === 'owner' ? 'Workspace · Owner' : 'Workspace · Operator';
    $('dash-who').textContent = walletWorkspace
      ? `${workspace.role === 'owner' ? 'Owner' : 'Operator'} · ${short(wallet.address)}`
      : workspace.role === 'owner'
        ? 'Owner'
        : 'Operator';
    $('dash-access').hidden = workspace.role !== 'owner';
    put(
      $('workspace-facts'),
      el('dt', { text: 'Name' }),
      el('dd', { text: workspace.name }),
      el('dt', { text: 'Workspace ID' }),
      el('dd', { text: workspace.workspaceId }),
      el('dt', { text: 'Your role' }),
      el('dd', { text: ROLE[workspace.role] ?? workspace.role }),
      el('dt', { text: 'Opened' }),
      el('dd', { text: utc(workspace.createdAt) }),
      walletWorkspace ? [el('dt', { text: 'Signed in with' }), el('dd', { text: `Wallet ${short(wallet.address)}` })] : null,
    );
    $('token-admin').hidden = workspace.role !== 'owner';
    $('keep-note').textContent = walletWorkspace
      ? 'This tab holds no token. It uses your wallet session, which ends after 24 hours or when you sign out of the wallet.'
      : 'This tab keeps your token in session storage only. It is forgotten when the tab closes or when you sign out.';
    $('sign-out').textContent = walletWorkspace ? 'Leave workspace' : 'Sign out';
    renderWalletLink();
  }

  // Wallet

  const short = (address) => `${address.slice(0, 6)}...${address.slice(-4)}`;
  const linked = (id) => wallet?.workspaces?.some((item) => item.workspaceId === id) === true;

  $('report-check').addEventListener('click', () => {
    const current = workspace;
    const output = $('report-result');
    output.replaceChildren();
    act($('report-check'), $('report-error'), async () => {
      const data = await api('GET', '/v1/wallet/spend-report');
      if (workspace !== current || data.workspaceId !== walletWorkspace) return;
      output.append(el('p', { text: `Tier ${data.tier} · ${usd(data.confirmedMicros)} reported through ${utc(data.through)}` }));
      if (!data.providers.length) {
        output.append(el('p', { text: 'No live requests in the last 90 days. Sandbox activity is excluded.' }));
        return;
      }
      function breakdown(title, items, label) {
        const list = el('ul');
        items.forEach((item, index) => {
          const jobs = item.jobs ? `${item.jobs} ${item.jobs === 1 ? 'job' : 'jobs'} · ` : '';
          list.append(
            el(
              'li',
              null,
              el('strong', { text: label(item, index) }),
              el('span', { text: usd(item.confirmedMicros) }),
              el('small', { text: `${jobs}${item.requests} ${item.requests === 1 ? 'request' : 'requests'} · ${item.blocked} blocked` }),
            ),
          );
        });
        output.append(el('h3', { text: title }), list);
      }
      breakdown('By provider', data.providers, (item) => item.provider);
      if (data.periods) breakdown('30-day comparison', data.periods, (_, index) => ['Last 30 days', '31 to 60 days ago', '61 to 90 days ago'][index]);
      if (data.jobs) {
        breakdown(data.jobs.length > 5 ? 'Top 5 jobs by cost' : 'By job', data.jobs.slice(0, 5), (item) => item.clientRef);
        output.append(
          el('button', {
            type: 'button',
            class: 'secondary',
            text: 'Export all jobs (JSON)',
            onclick: () => {
              const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
              const link = el('a', { href: url, download: `vesuna-report-${data.through.slice(0, 10)}.json`, hidden: true });
              output.append(link);
              link.click();
              link.remove();
              setTimeout(() => URL.revokeObjectURL(url), 30000);
            },
          }),
        );
      }
    });
  });

  function setWalletWorkspace(id) {
    $('report').hidden = !id;
    $('report').open = false;
    $('report-error').textContent = '';
    $('report-result').replaceChildren();
    walletWorkspace = id;
    try {
      if (id) sessionStorage.setItem(WALLET_STORE, id);
      else sessionStorage.removeItem(WALLET_STORE);
    } catch {
      // Storage can be switched off. The choice then lasts until the page reloads.
    }
  }

  async function loadWallet() {
    const state = await api('GET', '/v1/wallet/session');
    if (!state.signedIn) {
      wallet = null;
      return;
    }
    wallet = { address: state.address, csrfToken: state.csrfToken, workspaces: [] };
    wallet.workspaces = (await api('GET', '/v1/wallet/links')).workspaces;
  }

  function renderWallet() {
    document.dispatchEvent(new Event('vesuna:wallet'));
    $('wallet-part').hidden = !walletEnabled;
    $('wallet-out').hidden = wallet !== null;
    $('wallet-in').hidden = wallet === null;
    $('wallet-title').textContent = wallet ? 'Your workspaces' : 'Use a linked wallet';
    // The wallet may have just signed in or out while this view was open, so the shell around it is chosen again.
    if (!$('signed-out').hidden) show('out');
    if (!wallet) return;
    $('wallet-who').textContent = `Signed in as ${wallet.address}.`;
    $('wallet-empty').hidden = wallet.workspaces.length > 0;
    put(
      $('wallet-workspaces'),
      wallet.workspaces.map((item) => {
        const open = el('button', { type: 'button', class: 'primary', text: 'Open' });
        open.addEventListener('click', () => act(open, $('wallet-in-error'), () => openLinked(item.workspaceId)));
        return el(
          'li',
          null,
          el('div', null, el('strong', { text: item.name }), el('span', { text: `${item.workspaceId} · ${item.jobs} ${item.jobs === 1 ? 'job' : 'jobs'}` })),
          open,
        );
      }),
    );
  }

  function renderWalletLink() {
    const owner = workspace?.role === 'owner';
    $('wallet-link').hidden = !walletEnabled || !owner;
    if (!walletEnabled || !owner) return;
    const isLinked = linked(workspace.workspaceId);
    $('wallet-link-note').textContent = isLinked
      ? `Wallet ${wallet.address} can open this workspace as owner and replace its tokens. Removing the link does not change any token.`
      : wallet
        ? `Link wallet ${wallet.address} and it can open this workspace as owner, even if both tokens are lost.`
        : 'Link a wallet and it can open this workspace as owner, even if both tokens are lost. Your wallet signs one message. No transaction is sent.';
    $('wallet-link-button').textContent = isLinked ? 'Remove the wallet link' : wallet ? 'Link this wallet' : 'Sign in with a wallet to link it';
  }

  /** Opens a workspace through the wallet session. No token is kept in this tab. */
  async function openLinked(workspaceId) {
    remember(null);
    setWalletWorkspace(workspaceId);
    try {
      workspace = await api('GET', '/v1/workspace');
    } catch (error) {
      setWalletWorkspace(null);
      throw error;
    }
    clearReveal();
    renderWorkspace();
    show('jobs');
    setState('');
    announce(`Opened ${workspace.name} as owner with your wallet.`);
    focusOn($('workspace-title'));
    try {
      await loadJobs();
    } catch (error) {
      $('jobs-state').hidden = true;
      $('jobs-error').textContent = `${error.message} Use Refresh to try again.`;
    }
  }

  async function connectWallet() {
    let session;
    try {
      session = await window.VesunaWallet.connect();
    } catch {
      // The dialog was closed without signing in.
      return false;
    }
    wallet = { address: session.address, csrfToken: session.csrfToken, workspaces: session.workspaces };
    return true;
  }

  /** Signs in with a candidate token. The token is kept only once the server has accepted it. */
  async function signIn(candidate) {
    const before = token;
    token = candidate;
    try {
      workspace = await api('GET', '/v1/workspace');
    } catch (error) {
      token = before;
      if (error instanceof ApiError && error.status === 401) {
        throw new ApiError(401, error.code, 'The server does not know this token. Check that you pasted all of it. A replaced token stops working.');
      }
      throw error;
    }
    remember(candidate);
    clearReveal();
    $('token-input').value = '';
    renderWorkspace();
    show('jobs');
    setState('');
    announce(`Signed in to ${workspace.name} as ${workspace.role}.`);
    focusOn($('workspace-title'));
    try {
      await loadJobs();
    } catch (error) {
      $('jobs-state').hidden = true;
      $('jobs-error').textContent = `${error.message} Use Refresh to try again.`;
    }
  }

  // Jobs

  const STATUS = { open: 'Open', frozen: 'Frozen', canceled: 'Canceled' };
  const cell = (label, text, numeric) => el('td', { 'data-label': label, class: numeric ? 'num' : null, text });

  // Totals for the overview, added up from the jobs this page has loaded.
  function renderTiles() {
    const sum = (pick) => jobs.reduce((total, job) => total + Number(pick(job)), 0);
    const tile = (label, text, note) => el('div', null, el('dt', { text: label }), el('dd', { text }), note ? el('dd', { class: 'sub', text: note }) : null);
    const open = jobs.filter((job) => job.status === 'open').length;
    put(
      $('dash-tiles'),
      tile('Jobs', String(jobs.length), `${open} open`),
      tile('Total limit', usd(sum((job) => job.budget.limitMicros))),
      tile('Spent', usd(sum((job) => job.budget.confirmedMicros))),
      tile('Held', usd(sum((job) => job.budget.heldMicros)), 'Reserved for requests in flight'),
      tile('Left', usd(sum((job) => job.budget.availableMicros))),
      tile('Blocked requests', String(sum((job) => job.blocked)), `of ${sum((job) => job.requests)} checked`),
    );
    $('dash-first').hidden = jobs.length > 0;
    $('dash-latest').hidden = jobs.length === 0;
    put(
      $('dash-latest-list'),
      jobs
        .slice(0, 5)
        .map((job) =>
          el(
            'li',
            null,
            el('button', { type: 'button', class: 'job-open', text: job.clientRef, onclick: () => openJob(job.jobId) }),
            el('span', { text: STATUS[job.status] ?? job.status }),
            el('span', { class: 'num', text: `${usd(job.budget.confirmedMicros)} of ${usd(job.budget.limitMicros)} spent` }),
          ),
        ),
    );
    $('dash-tiles-note').textContent =
      jobs.length === 0
        ? ''
        : jobs.length === 100
          ? 'Totals cover the newest 100 jobs, which is as many as this page loads.'
          : 'Totals cover every job in this workspace.';
  }

  function renderJobs() {
    renderTiles();
    updateCodeJobs();
    const wrap = $('jobs-wrap');
    const state = $('jobs-state');
    wrap.hidden = jobs.length === 0;
    if (jobs.length === 0) {
      state.textContent =
        'No jobs yet. Create one under New job with a client reference and a dollar limit. Then your code asks that job before each paid request, as shown under Code.';
      state.hidden = false;
      put($('jobs-body'));
      return;
    }
    state.textContent = jobs.length === 100 ? 'Showing the newest 100 jobs. Select a job to see its statement.' : 'Select a job to see its statement.';
    put(
      $('jobs-body'),
      jobs.map((job) =>
        el(
          'tr',
          null,
          el(
            'th',
            { scope: 'row' },
            el('button', { type: 'button', class: 'job-open', text: job.clientRef, onclick: () => openJob(job.jobId) }),
            job.policyId === CALLER_REPORTED ? null : el('span', { class: 'sub', text: 'Read only here: this job uses the simulated-price policy.' }),
          ),
          cell('Status', STATUS[job.status] ?? job.status),
          cell('Limit', usd(job.budget.limitMicros), true),
          cell('Spent', usd(job.budget.confirmedMicros), true),
          cell('Held', usd(job.budget.heldMicros), true),
          cell('Left', usd(job.budget.availableMicros), true),
          cell('Requests', String(job.requests), true),
          cell('Blocked', String(job.blocked), true),
        ),
      ),
    );
  }

  async function loadJobs() {
    const state = $('jobs-state');
    if (jobs.length === 0) {
      state.textContent = 'Loading jobs.';
      state.hidden = false;
    }
    jobs = (await api('GET', '/v1/jobs')).jobs;
    renderJobs();
  }

  // One job

  const REASON = {
    over_limit: 'it would go over the limit',
    provider_not_approved: 'this job does not allow that provider',
    job_frozen: 'the job is frozen',
    job_canceled: 'the job is canceled',
    deadline_passed: 'the deadline for this job has passed',
    quote_expired: 'the hold expired before the request was sent',
    no_charge_reported_by_caller: 'your code reported no charge',
    canceled_by_owner: 'the owner canceled the job',
    overcharge: 'a reported charge was above its hold',
    resolved_by_owner: 'the owner settled it',
  };
  const reasonText = (reason) => REASON[reason] ?? String(reason).replaceAll('_', ' ');

  function lineResult(line) {
    if (line.state === 'denied') return `Blocked: ${reasonText(line.reason ?? 'unknown reason')}`;
    if (line.state === 'held') return 'Allowed. Waiting for the charge to be reported.';
    if (line.state === 'unknown') return 'Allowed. Outcome unknown, still held.';
    if (line.state === 'settled') return 'Charge reported';
    if (line.state === 'released') return 'No charge';
    return line.state;
  }

  function currentJob() {
    return jobs.find((job) => job.jobId === openJobId) ?? null;
  }

  function canOperate() {
    return currentJob()?.policyId === CALLER_REPORTED;
  }

  function reportForm(line) {
    const inputId = `charge-${line.operationId}`;
    const input = el('input', { id: inputId, type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    const alert = el('p', { class: 'form-error', role: 'alert' });
    const report = el('button', { type: 'submit', class: 'secondary', text: 'Report charge' });
    const none = el('button', { type: 'button', class: 'secondary', text: 'No charge' });
    const form = el(
      'form',
      { class: 'report', novalidate: true },
      el('label', { for: inputId, text: `What "${line.label}" really cost, in dollars` }),
      input,
      report,
      none,
      alert,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      input.removeAttribute('aria-invalid');
      act(report, alert, async () => {
        const result = await api('POST', `${jobPath()}/operations/${encodeURIComponent(line.operationId)}/settlement`, { chargedMicros: toMicros(input) });
        const message = result.overcharged
          ? `Recorded ${usd(result.confirmedMicros)} for "${line.label}". That is above the ${usd(line.quotedMaxMicros)} hold, so the job is now frozen.`
          : `Recorded ${usd(result.confirmedMicros)} for "${line.label}". ${usd(result.releasedMicros ?? '0')} of the hold was freed.`;
        await refreshJob(message);
      });
    });
    input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
    none.addEventListener('click', () =>
      act(none, alert, async () => {
        const result = await api('POST', `${jobPath()}/operations/${encodeURIComponent(line.operationId)}/release`, {});
        await refreshJob(`No charge for "${line.label}". The whole ${usd(result.releasedMicros ?? line.heldMicros)} hold was freed.`);
      }),
    );
    return form;
  }

  function renderStatement() {
    const job = currentJob();
    const totals = statement.totals;
    const limit = BigInt(statement.limitMicros);
    const spent = BigInt(totals.confirmedMicros);
    const held = BigInt(totals.heldMicros);
    const owner = workspace.role === 'owner';
    const operable = canOperate();

    $('budget-limit').textContent = usd(limit);
    $('budget-spent').textContent = usd(spent);
    $('budget-held').textContent = usd(held);
    $('budget-left').textContent = usd(totals.availableMicros);

    // Widths are attributes on SVG shapes. The page's policy forbids inline styles.
    const whole = spent + held > limit ? spent + held : limit;
    const share = (part) => (whole === 0n ? 0 : Number((part * 10000n) / whole) / 100);
    $('bar-spent').setAttribute('width', `${share(spent)}%`);
    $('bar-held').setAttribute('x', `${share(spent)}%`);
    $('bar-held').setAttribute('width', `${share(held)}%`);
    $('budget-bar-text').textContent = `${usd(spent)} spent, ${usd(held)} held and ${usd(totals.availableMicros)} left of a ${usd(limit)} limit.`;

    const status =
      statement.status === 'open'
        ? 'This job is open.'
        : statement.status === 'frozen'
          ? `This job is frozen because ${reasonText(statement.statusReason ?? 'overcharge')}. It refuses new requests.`
          : `This job is canceled${statement.statusReason ? ` because ${reasonText(statement.statusReason)}` : ''}. It refuses new requests.`;
    $('job-state').textContent = operable ? status : `${status} It uses the simulated-price policy, so this page shows it read only.`;
    put(
      $('job-facts'),
      el('dt', { text: 'Job ID' }),
      el('dd', { text: statement.jobId }),
      job ? [el('dt', { text: 'Created' }), el('dd', { text: utc(job.createdAt) })] : null,
      el('dt', { text: 'Requests blocked' }),
      el('dd', { text: String(totals.rejectedCount) }),
      el('dt', { text: 'Statement as of' }),
      el('dd', { text: utc(statement.generatedAt) }),
    );
    $('job-notice').textContent = statement.notice ?? '';
    $('job-body').hidden = false;

    $('hand-check').hidden = !(operable && statement.status === 'open');
    $('cancel-block').hidden = !(owner && statement.status !== 'canceled');
    $('limit-form').hidden = statement.status === 'canceled';

    const lines = statement.operations;
    $('statement-wrap').hidden = lines.length === 0;
    $('statement-empty').hidden = lines.length !== 0;
    $('statement-empty').textContent = operable
      ? 'No requests yet. Lines appear here when your code, or the form above, asks this job about a request.'
      : 'No requests yet.';
    put(
      $('statement-body'),
      lines.map((line) => {
        const waiting = operable && (line.state === 'held' || line.state === 'unknown');
        return [
          el(
            'tr',
            { class: waiting ? 'has-actions' : null },
            el('th', { scope: 'row' }, line.label, el('span', { class: 'sub', text: line.provider })),
            cell('Result', lineResult(line)),
            cell('Maximum', usd(line.quotedMaxMicros), true),
            cell('Charged', line.confirmedMicros === null ? (waiting ? 'Not reported yet' : 'None') : usd(line.confirmedMicros), true),
            cell('Held', usd(line.heldMicros ?? '0'), true),
            cell('Freed', usd(line.releasedMicros ?? '0'), true),
          ),
          waiting ? el('tr', { class: 'line-actions' }, el('td', { colspan: '6' }, reportForm(line))) : null,
        ];
      }),
    );

    $('limit-now').textContent = `The limit is ${usd(limit)}.`;
    const history = $('limit-history');
    history.hidden = statement.limitHistory.length === 0;
    put(
      history,
      statement.limitHistory.map((change) => el('li', { text: `Changed from ${usd(change.fromMicros)} to ${usd(change.toMicros)}.` })),
    );
    const requests = $('limit-requests');
    requests.hidden = statement.limitRequests.length === 0;
    put(
      requests,
      statement.limitRequests.map((request) => {
        const ask = `Request for a ${usd(request.requestedMicros)} limit (it was ${usd(request.fromMicros)}).`;
        if (request.state !== 'pending') {
          const outcome = { approved: 'Approved.', rejected: 'Rejected.', expired: 'Expired without a decision.' }[request.state] ?? request.state;
          return el('li', { text: `${ask} ${outcome}` });
        }
        const waits = `${ask} Waiting for the owner until ${utc(request.expiresAt)}.`;
        if (!owner) return el('li', { text: waits });
        const approve = el('button', { type: 'button', class: 'primary', text: `Approve ${usd(request.requestedMicros)}` });
        const reject = el('button', { type: 'button', class: 'secondary', text: 'Reject' });
        const decide = (button, decision) =>
          act(button, $('limit-error'), async () => {
            const result = await api('POST', `${jobPath()}/approvals`, {
              amendmentId: request.requestId,
              decision,
              expectedPolicyVersion: statement.policyVersion,
            });
            await refreshJob(
              decision === 'approve' ? `Approved. The limit is now ${usd(result.limitMicros)}.` : `Rejected. The limit stays at ${usd(result.limitMicros)}.`,
              $('limit-title'),
            );
          });
        approve.addEventListener('click', () => decide(approve, 'approve'));
        reject.addEventListener('click', () => decide(reject, 'reject'));
        return el('li', null, el('p', { text: waits }), el('div', { class: 'actions' }, approve, reject));
      }),
    );
  }

  const jobPath = () => `/v1/jobs/${encodeURIComponent(openJobId)}`;

  /** Reloads the open job and the list behind it, then says what just happened. */
  async function refreshJob(message, focusTarget) {
    const jobId = openJobId;
    const [nextStatement, nextJobs] = await Promise.all([api('GET', `${jobPath()}/statement`), api('GET', '/v1/jobs')]);
    if (jobId !== openJobId) return;
    statement = nextStatement;
    jobs = nextJobs.jobs;
    renderJobs();
    renderStatement();
    $('job-state').hidden = false;
    if (message) announce(message);
    if (focusTarget) {
      focusTarget.setAttribute('tabindex', '-1');
      focusOn(focusTarget);
    } else if (document.activeElement === document.body) {
      // The control that was used is gone, for example the form of a line that is now reported.
      $('statement-title').setAttribute('tabindex', '-1');
      focusOn($('statement-title'));
    }
  }

  async function openJob(jobId) {
    openJobId = jobId;
    statement = null;
    const job = currentJob();
    $('job-title').textContent = job?.clientRef ?? jobId;
    $('job-state').textContent = 'Loading the statement.';
    $('job-body').hidden = true;
    $('hand-check').hidden = true;
    $('cancel-block').hidden = true;
    $('check-answer').hidden = true;
    for (const id of ['job-error', 'statement-error', 'limit-error', 'limit-form-error', 'check-error', 'cancel-error']) $(id).textContent = '';
    put($('statement-body'));
    $('statement-wrap').hidden = true;
    $('statement-empty').hidden = true;
    show('job');
    setPane('jobs');
    updateCodeJobs();
    focusOn($('job-title'));
    try {
      await refreshJob(`Opened the job ${job?.clientRef ?? jobId}.`, $('job-title'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        signOut('The server no longer accepts this token. It may have been replaced. Paste the current one to continue.');
        return;
      }
      $('job-state').textContent = 'The statement could not be loaded.';
      $('job-error').textContent = error instanceof ApiError ? `${error.message} Go back to all jobs and open it again.` : 'Reload the page and try again.';
    }
  }

  function closeJob() {
    openJobId = null;
    statement = null;
    show('jobs');
    focusOn($('jobs-title'));
  }

  // The example at the bottom. Built here so the address is this server's own.

  const codeJob = $('code-job');
  codeJob.addEventListener('change', renderCode);

  function updateCodeJobs() {
    const selected = openJobId ?? codeJob.value;
    const eligible = jobs.filter((job) => job.policyId === CALLER_REPORTED && job.status === 'open');
    put(
      codeJob,
      eligible.map((job) =>
        el('option', {
          value: job.jobId,
          text: `${job.clientRef} · ${job.jobId.slice(0, 8)} · ${usd(job.budget.availableMicros)} left`,
        }),
      ),
    );
    if (eligible.some((job) => job.jobId === selected)) {
      codeJob.value = selected;
    } else if (eligible.length && (selected || eligible.length > 1)) {
      codeJob.prepend(el('option', { value: '', text: 'Choose an open job', disabled: true }));
      codeJob.value = '';
    }
    $('code-choice').hidden = !eligible.length;
    renderCode();
  }

  function renderCode() {
    const jobId = codeJob.value || 'YOUR_JOB_ID';
    $('agent-code').textContent = `const BASE = '${location.origin}';
const TOKEN = process.env.VESUNA_TOKEN;
const JOB = '${jobId}';

async function vesuna(path, body, headers = {}) {
  const response = await fetch(BASE + '/v1/jobs/' + JOB + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? 'HTTP ' + response.status);
  return data;
}

async function callProvider() {
  // YOUR OWN PROVIDER CALL GOES HERE, with your own API key.
  // Return what it cost in millionths of a dollar ('12000' is $0.012),
  // worked out from the usage the provider reports.
  throw new Error('Replace callProvider with your own request.');
}

// 1. Ask before spending. Amounts are strings in millionths of a dollar: '50000' is $0.05.
//    Send the same Idempotency-Key again only when you retry this same request.
const hold = await vesuna(
  '/reservations',
  { label: 'summarize brief', provider: 'openai', maxMicros: '50000' },
  { 'Idempotency-Key': crypto.randomUUID() },
);

// 2. Blocked means stop. Do not call the provider.
if (hold.decision !== 'allowed') {
  throw new Error('Blocked by the job budget: ' + hold.reason);
}

const operation = '/operations/' + hold.operationId;
let chargedMicros;
try {
  // 3. Make the request yourself.
  chargedMicros = await callProvider();
} catch (error) {
  // 4. It failed and cost nothing: give the whole hold back.
  await vesuna(operation + '/release', {});
  throw error;
}

// 5. Report what it cost. The unused part of the hold is freed.
const settled = await vesuna(operation + '/settlement', { chargedMicros: String(chargedMicros) });
console.log('Left on this job:', settled.balance.availableMicros);
`;
    $('code-note').replaceChildren(
      'Node 20 or newer. Save it as agent.mjs and set ',
      el('code', { text: 'VESUNA_TOKEN' }),
      jobId === 'YOUR_JOB_ID'
        ? ' to your operator token. Create or select an open job to fill in YOUR_JOB_ID.'
        : ' to your operator token. The selected job ID is filled in. Adjust the provider and maximum cost for your request.',
    );
  }

  // Forms and buttons

  onSubmit('create-form', 'create-error', async (form) => {
    const name = required(form.elements.name, 'Enter a name of 2 to 80 characters.', 2);
    let made;
    try {
      made = await api('POST', '/v1/workspaces', { name });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        signUpOpen = false;
        showSignedOut('');
        throw new ApiError(404, 'sign_up_closed', 'This server does not let visitors open a workspace. Its admin creates them.');
      }
      throw error;
    }
    fresh = made.tokens;
    if (made.walletLinked && wallet) wallet.workspaces = (await api('GET', '/v1/wallet/links')).workspaces;
    form.reset();
    $('owner-token').textContent = fresh.owner;
    $('operator-token').textContent = fresh.operator;
    $('new-tokens-title').textContent = `Save both tokens for ${made.name} now`;
    showSignedOut('');
    announce(`Workspace ${made.name} is open. Save both tokens now. They cannot be shown again.`);
    focusOn($('new-tokens-title'));
  });

  $('continue-owner').addEventListener('click', () =>
    act($('continue-owner'), $('continue-error'), async () => {
      await signIn(fresh.owner);
    }),
  );

  onSubmit('token-form', 'token-error', async (form) => {
    const field = form.elements.token;
    const candidate = required(field, 'Paste a workspace token.');
    if (!/^jbk_\S{43}$/.test(candidate)) throw new FieldError(field, 'A token starts with jbk_ and is 47 characters long. Check that you pasted all of it.');
    await signIn(candidate);
  });

  $('token-toggle').addEventListener('click', () => {
    const field = $('token-input');
    const reveal = field.type === 'password';
    field.type = reveal ? 'text' : 'password';
    $('token-toggle').textContent = reveal ? 'Hide' : 'Show';
    $('token-toggle').setAttribute('aria-pressed', String(reveal));
  });

  $('sign-out').addEventListener('click', () => (workspace ? signOut() : $('wallet-sign-out').click()));

  $('wallet-connect').addEventListener('click', () =>
    act($('wallet-connect'), $('wallet-error'), async () => {
      if (!(await connectWallet())) return;
      renderWallet();
      announce(`Signed in with wallet ${short(wallet.address)}.`);
      focusOn($('wallet-title'));
    }),
  );
  $('wallet-sign-out').addEventListener('click', () =>
    act($('wallet-sign-out'), $('wallet-in-error'), async () => {
      await api('POST', '/v1/wallet/sign-out', {});
      wallet = null;
      renderWallet();
      announce('Signed out of the wallet.');
      focusOn($('wallet-title'));
    }),
  );
  $('wallet-link-button').addEventListener('click', () =>
    act($('wallet-link-button'), $('wallet-link-error'), async () => {
      if (!wallet) {
        if (await connectWallet()) renderWalletLink();
        return;
      }
      if (linked(workspace.workspaceId)) {
        await api('POST', `/v1/wallet/links/${workspace.workspaceId}/removal`, {});
        wallet.workspaces = wallet.workspaces.filter((item) => item.workspaceId !== workspace.workspaceId);
        if (walletWorkspace) {
          signOut('The wallet link was removed, so the wallet can no longer open this workspace. Its tokens still work.');
          return;
        }
        announce('The wallet link was removed.');
      } else {
        // Sent with the owner token of this tab and the wallet session together: the server asks for both.
        await api('POST', '/v1/wallet/links', {});
        wallet.workspaces = (await api('GET', '/v1/wallet/links')).workspaces;
        announce(`Wallet ${short(wallet.address)} is linked to this workspace.`);
      }
      renderWalletLink();
    }),
  );
  $('job-back').addEventListener('click', closeJob);
  $('jobs-refresh').addEventListener('click', () =>
    act($('jobs-refresh'), $('jobs-error'), async () => {
      await loadJobs();
      announce(jobs.length === 1 ? 'The list shows 1 job.' : `The list shows ${jobs.length} jobs.`);
    }),
  );

  onSubmit('job-form', 'job-form-error', async (form) => {
    const clientRef = required(form.elements.clientRef, 'Enter a client reference.');
    const limitMicros = toMicros(form.elements.limit);
    const providerField = form.elements.providers;
    const providers = providerField.value
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    const bad = providers.find((name) => !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(name));
    if (bad) throw new FieldError(providerField, `"${bad}" is not a provider name. Use lowercase letters, digits, dots and hyphens, separated by commas.`);
    const body = { policyId: CALLER_REPORTED, clientRef, limitMicros };
    if (providers.length > 0) body.providers = providers.join(',');
    const made = await api('POST', '/v1/jobs', body);
    form.reset();
    await loadJobs();
    await openJob(made.jobId);
  });

  onSubmit('check-form', 'check-error', async (form) => {
    $('check-answer').hidden = true;
    const label = required(form.elements.label, 'Say what the request is for.');
    const providerField = form.elements.provider;
    const provider = required(providerField, 'Enter the provider name, such as openai.');
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(provider)) {
      throw new FieldError(providerField, 'Use a lowercase provider name: letters, digits, dots and hyphens, such as openai.');
    }
    const maxMicros = toMicros(form.elements.max);
    if (maxMicros === '0') throw new FieldError(form.elements.max, 'Enter an amount above $0.');
    const result = await api('POST', `${jobPath()}/reservations`, { label, provider, maxMicros }, { 'Idempotency-Key': crypto.randomUUID() });
    let verdict;
    let detail;
    if (result.decision === 'allowed') {
      verdict = `Allowed. ${usd(result.heldMicros)} is held.`;
      detail = `Your code would now call ${provider} itself. To finish this test, report what "${label}" cost, or mark it as no charge, in the statement below.`;
    } else if (result.reason === 'over_limit') {
      const short = BigInt(result.maximumMicros) - BigInt(result.balance.availableMicros);
      verdict = `Blocked. It is ${usd(short)} over what is left.`;
      detail = `The request could cost up to ${usd(result.maximumMicros)} and the job has ${usd(result.balance.availableMicros)} left. Nothing was held. Your code must not send this request.`;
    } else {
      verdict = `Blocked: ${reasonText(result.reason)}.`;
      detail = 'Nothing was held. Your code must not send this request.';
    }
    form.reset();
    $('check-verdict').textContent = verdict;
    $('check-detail').textContent = detail;
    $('check-answer').hidden = false;
    $('check-verdict').setAttribute('tabindex', '-1');
    await refreshJob(`${verdict} ${detail}`, $('check-verdict'));
  });

  onSubmit('limit-form', 'limit-form-error', async (form) => {
    const limitMicros = toMicros(form.elements.limit);
    const made = await api('POST', `${jobPath()}/amendments`, { limitMicros });
    form.reset();
    await refreshJob(
      workspace.role === 'owner'
        ? `Request for a ${usd(made.requestedLimitMicros)} limit recorded. Approve or reject it above.`
        : `Request for a ${usd(made.requestedLimitMicros)} limit recorded. It waits for the owner.`,
      $('limit-title'),
    );
  });

  $('csv-download').addEventListener('click', () =>
    act($('csv-download'), $('statement-error'), async () => {
      const response = await send('GET', `${jobPath()}/statement?format=csv`, undefined, { accept: 'text/csv' });
      if (!response.ok) {
        let message = `The server answered with HTTP ${response.status}.`;
        try {
          message = (await response.json()).error.message;
        } catch {
          // Keep the plain message.
        }
        throw new ApiError(response.status, 'csv_failed', message);
      }
      // A plain link cannot carry the token, so the file is fetched and handed to the browser from memory.
      const url = URL.createObjectURL(await response.blob());
      const link = el('a', { href: url, download: `vesuna-statement-${openJobId}.csv`, hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      announce('The statement was downloaded as a CSV file.');
    }),
  );

  $('cancel-job').addEventListener('click', () =>
    act($('cancel-job'), $('cancel-error'), async () => {
      const name = currentJob()?.clientRef ?? openJobId;
      if (!confirm(`Cancel the job "${name}"? It will refuse every new request and cannot be reopened.`)) return;
      await api('POST', `${jobPath()}/cancel`, {});
      await refreshJob(`The job ${name} is canceled.`, $('job-title'));
    }),
  );

  onSubmit('replace-form', 'replace-error', async (form) => {
    const role = form.elements.role.value;
    const warning =
      role === 'owner' && walletWorkspace
        ? 'Replace the owner token? The current one stops working at once. This tab stays signed in with your wallet.'
        : role === 'owner'
          ? 'Replace the owner token? The one this tab is using stops working at once. This tab switches to the new one.'
          : 'Replace the operator token? The current one stops working at once, so code that uses it fails until you update it.';
    if (!confirm(warning)) return;
    const made = await api('POST', '/v1/tokens', { role });
    // A tab opened with the wallet keeps using the wallet session and never stores the token.
    if (made.role === 'owner' && !walletWorkspace) remember(made.token);
    $('replaced-token').textContent = made.token;
    $('replaced-title').textContent = `New ${made.role} token`;
    $('replaced-note').textContent =
      made.role === 'owner' && walletWorkspace
        ? 'Save it now. This page cannot show it again. The old owner token no longer works. This tab stays signed in with your wallet.'
        : made.role === 'owner'
          ? 'Save it now. This page cannot show it again. The old owner token no longer works and this tab now uses the new one.'
          : 'Save it now and put it in your code. This page cannot show it again. The old operator token no longer works.';
    $('replaced').hidden = false;
    announce(`New ${made.role} token created. Save it now. It cannot be shown again.`);
    focusOn($('replaced-title'));
  });

  $('replaced-done').addEventListener('click', () => {
    $('replaced-token').textContent = '';
    $('replaced').hidden = true;
    announce('The token is hidden.');
    focusOn($('token-admin-title'));
  });
  $('token-admin-title').setAttribute('tabindex', '-1');

  // Start

  async function boot() {
    show('none');
    setState('Checking this server.');
    try {
      const status = await api('GET', '/status');
      setBuild(status.build);
      signUpOpen = status.workspaces?.signUp === 'open';
      walletEnabled = status.workspaces?.walletSignIn === true && typeof window.VesunaWallet?.connect === 'function';
    } catch {
      // The forms below still report a server that does not answer.
    }
    if (walletEnabled) {
      try {
        await loadWallet();
      } catch {
        // Without an answer the page shows the wallet as signed out. Signing in again repairs it.
        wallet = null;
      }
    }
    const saved = remembered();
    if (!saved) {
      let reopen = null;
      try {
        reopen = sessionStorage.getItem(WALLET_STORE);
      } catch {
        // Storage can be switched off.
      }
      if (wallet && reopen && linked(reopen)) {
        setState('Loading your workspace.');
        try {
          await openLinked(reopen);
          return;
        } catch {
          // Falls through to the signed-out view, where the workspace is listed again.
        }
      }
      // A wallet with exactly one workspace goes straight into it.
      if (wallet && !reopen && wallet.workspaces.length === 1) {
        setState('Loading your workspace.');
        try {
          await openLinked(wallet.workspaces[0].workspaceId);
          return;
        } catch {
          // Falls through to the list.
        }
      }
      showSignedOut('');
      return;
    }
    setState('Loading your workspace.');
    try {
      token = saved;
      workspace = await api('GET', '/v1/workspace');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        remember(null);
        showSignedOut('The saved token no longer works. It may have been replaced. Paste the current one to continue.');
        return;
      }
      setState(`${error.message} Your token is still saved in this tab.`, true);
      return;
    }
    renderWorkspace();
    show('jobs');
    setState('');
    try {
      await loadJobs();
    } catch (error) {
      $('jobs-state').hidden = true;
      $('jobs-error').textContent = `${error.message} Use Refresh to try again.`;
    }
  }

  $('boot-retry').addEventListener('click', () => {
    $('boot-retry').disabled = true;
    boot().finally(() => {
      $('boot-retry').disabled = false;
    });
  });

  renderCode();
  boot();
})();
