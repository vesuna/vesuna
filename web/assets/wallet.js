// Wallet sign-in: finds the wallets in this browser, lets the visitor pick one, and trades one signed text for a session.
// Nothing here asks a wallet for a transaction. The only requests are the account address and one message signature.
(() => {
  const { el, put } = window.JobBudget;

  // Shown in this order. A wallet found in the browser is matched by the identifier it announces.
  const KNOWN = [
    {
      id: 'metamask',
      name: 'MetaMask',
      rdns: ['io.metamask', 'io.metamask.mobile'],
      site: 'https://metamask.io/download',
      open: (url) => `https://metamask.app.link/dapp/${url.replace(/^https?:\/\//, '')}`,
    },
    { id: 'rabby', name: 'Rabby', rdns: ['io.rabby'], site: 'https://rabby.io' },
    {
      id: 'coinbase',
      name: 'Coinbase Wallet',
      rdns: ['com.coinbase.wallet'],
      site: 'https://www.coinbase.com/wallet/downloads',
      open: (url) => `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(url)}`,
    },
    {
      id: 'trust',
      name: 'Trust Wallet',
      rdns: ['com.trustwallet.app'],
      site: 'https://trustwallet.com/download',
      open: (url) => `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(url)}`,
    },
    { id: 'okx', name: 'OKX Wallet', rdns: ['com.okex.wallet'], site: 'https://www.okx.com/web3' },
    {
      id: 'phantom',
      name: 'Phantom',
      rdns: ['app.phantom'],
      site: 'https://phantom.app/download',
      open: (url) => `https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(new URL(url).origin)}`,
    },
    { id: 'rainbow', name: 'Rainbow', rdns: ['me.rainbow'], site: 'https://rainbow.me/download' },
  ];

  // Wallets announce themselves (EIP-6963), so several can be installed without fighting over one global.
  const found = new Map();
  window.addEventListener('eip6963:announceProvider', (event) => {
    const info = event.detail?.info;
    const provider = event.detail?.provider;
    if (!info || typeof info.rdns !== 'string' || typeof info.name !== 'string' || typeof provider?.request !== 'function') return;
    found.set(info.rdns, {
      name: info.name.slice(0, 40),
      icon: typeof info.icon === 'string' && info.icon.startsWith('data:image/') ? info.icon : null,
      provider,
    });
    if (dialog?.open) renderList();
  });
  const discover = () => window.dispatchEvent(new Event('eip6963:requestProvider'));
  discover();

  const phone = () => matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 900px)').matches;

  let dialog = null;
  let list = null;
  let note = null;
  let settle = null;

  function entries() {
    const rows = [];
    const used = new Set();
    for (const wallet of KNOWN) {
      const rdns = wallet.rdns.find((name) => found.has(name));
      if (rdns) used.add(rdns);
      rows.push({ ...wallet, icon: `/assets/wallet-${wallet.id}.svg`, provider: rdns ? found.get(rdns).provider : null });
    }
    // Installed wallets outside the list above come with their own name and icon.
    for (const [rdns, wallet] of found) if (!used.has(rdns)) rows.push({ id: rdns, name: wallet.name, icon: wallet.icon, provider: wallet.provider });
    // An older wallet that only sets the shared global.
    if (found.size === 0 && typeof window.ethereum?.request === 'function')
      rows.unshift({ id: 'browser', name: 'Browser wallet', icon: null, provider: window.ethereum });
    return rows.sort((a, b) => Number(b.provider !== null) - Number(a.provider !== null));
  }

  function renderList() {
    const here = location.origin + location.pathname;
    put(
      list,
      entries().map((wallet) => {
        const icon = wallet.icon
          ? el('img', { src: wallet.icon, alt: '', width: '40', height: '40' })
          : el('span', { class: 'wallet-blank', 'aria-hidden': 'true', text: wallet.name.slice(0, 1) });
        const name = el('span', { class: 'wallet-name', text: wallet.name });
        if (wallet.provider) {
          return el(
            'li',
            null,
            el(
              'button',
              { type: 'button', class: 'wallet-row', onclick: () => choose(wallet) },
              icon,
              name,
              el('span', { class: 'wallet-tag', text: 'Detected' }),
            ),
          );
        }
        const mobile = phone() && wallet.open;
        return el(
          'li',
          null,
          el(
            'a',
            { class: 'wallet-row', href: mobile ? wallet.open(here) : wallet.site, rel: 'noreferrer', target: '_blank' },
            icon,
            name,
            el('span', { class: 'wallet-tag muted', text: mobile ? 'Open in app' : 'Get it' }),
          ),
        );
      }),
    );
  }

  function build() {
    list = el('ul', { class: 'wallet-list' });
    note = el('p', { class: 'wallet-note', role: 'status', 'aria-live': 'polite' });
    dialog = el(
      'dialog',
      { class: 'wallet-dialog', 'aria-labelledby': 'wallet-dialog-title' },
      el(
        'div',
        { class: 'wallet-head' },
        el('h2', { id: 'wallet-dialog-title', text: 'Sign in with a wallet' }),
        el('button', { type: 'button', class: 'secondary wallet-close', text: 'Close', onclick: () => dialog.close() }),
      ),
      el('p', { class: 'wallet-lede', text: 'Your wallet signs one message to prove the account is yours. No transaction is sent and nothing is charged.' }),
      list,
      note,
    );
    dialog.addEventListener('close', () => {
      const done = settle;
      settle = null;
      done?.reject(new Error('closed'));
    });
    document.body.append(dialog);
  }

  const toHex = (text) => `0x${[...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;

  async function post(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error?.message ?? `The server answered with HTTP ${response.status}.`);
    return data;
  }

  async function choose(wallet) {
    for (const row of list.querySelectorAll('.wallet-row')) row.setAttribute('aria-disabled', 'true');
    list.inert = true;
    try {
      note.textContent = `Waiting for ${wallet.name}. Approve the connection in your wallet.`;
      const accounts = await wallet.provider.request({ method: 'eth_requestAccounts' });
      const address = Array.isArray(accounts) ? accounts[0] : null;
      if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('The wallet did not return an account.');
      const challenge = await post('/v1/wallet/challenges', { address });
      note.textContent = `Check the message in ${wallet.name} and sign it. It should name ${location.host}.`;
      const signature = await wallet.provider.request({ method: 'personal_sign', params: [toHex(challenge.message), address] });
      note.textContent = 'Signing you in.';
      const session = await post('/v1/wallet/sessions', { nonce: challenge.nonce, signature });
      const done = settle;
      settle = null;
      dialog.close();
      done?.resolve(session);
    } catch (error) {
      // 4001 is the wallet's code for "the user said no".
      note.textContent =
        error?.code === 4001
          ? 'You declined in the wallet. Nothing was signed. Pick a wallet to try again.'
          : `${error?.message ?? 'The wallet did not answer.'} Pick a wallet to try again.`;
    } finally {
      list.inert = false;
      for (const row of list.querySelectorAll('.wallet-row')) row.removeAttribute('aria-disabled');
    }
  }

  /** Opens the picker. Resolves with the session once a wallet has signed, rejects when the dialog is closed. */
  function connect() {
    if (!dialog) build();
    discover();
    note.textContent = '';
    renderList();
    dialog.showModal();
    return new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
  }

  window.VesunaWallet = { connect };
})();
