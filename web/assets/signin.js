// The Sign in button in the header of every page. Signing in happens in the wallet picker; the workspace console does the rest.
(() => {
  const button = document.getElementById('nav-signin');
  const start = document.querySelector('.nav-start');
  const account = document.getElementById('nav-account');
  if (!button || !account || typeof window.VesunaWallet?.connect !== 'function') return;

  async function refresh() {
    let state = null;
    try {
      const response = await fetch('/v1/wallet/session', { headers: { accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
      if (response.ok) state = await response.json();
    } catch {
      // Without an answer the header stays as it was.
      return;
    }
    // A server that does not offer wallet sign-in shows neither.
    const signedIn = state?.signedIn === true && typeof state.address === 'string';
    if (start) start.hidden = signedIn;
    button.hidden = !!start || signedIn || state?.available !== true;
    account.hidden = !signedIn;
    // The button names where it leads. The address is in its tooltip and on the dashboard.
    if (signedIn) account.title = `Signed in as ${state.address.slice(0, 6)}...${state.address.slice(-4)}`;
  }

  button.addEventListener('click', async () => {
    try {
      await window.VesunaWallet.connect();
    } catch {
      // The picker was closed without signing in.
      return;
    }
    // The console lists the wallet's workspaces. On the console itself this reloads it with the session in place.
    location.assign('/dashboard');
  });

  // The console announces a sign-in or sign-out made with its own buttons.
  document.addEventListener('vesuna:wallet', refresh);
  refresh();
})();
