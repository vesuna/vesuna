// Shared by every page: menu, build label and the small DOM and money helpers.
(() => {
  document.documentElement.classList.add('js');

  if (location.pathname === '/' && ['#try', '#faq', '#budget-lab', '#decision-preview', '#watch', '#sheet', '#compare'].includes(location.hash)) {
    location.replace('/example' + location.search + location.hash);
  }

  const MICROS = 1000000n;

  /** Formats a microdollar string from the server. Display only: no result is derived here. */
  function usd(micros) {
    const value = BigInt(micros);
    const abs = value < 0n ? -value : value;
    let cents = (abs % MICROS).toString().padStart(6, '0').replace(/0+$/, '');
    if (cents.length < 2) cents = cents.padEnd(2, '0');
    return `${value < 0n ? '-' : ''}$${abs / MICROS}.${cents}`;
  }

  /** Builds an element. Text always goes through textContent, so server strings are never parsed as markup. */
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props ?? {})) {
      if (value === null || value === undefined || value === false) continue;
      if (name === 'class') node.className = value;
      else if (name === 'text') node.textContent = value;
      else if (name === 'onclick') node.addEventListener('click', value);
      else node.setAttribute(name, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child);
    }
    return node;
  }

  /** Replaces a node's children, skipping empty slots. replaceChildren alone would print null as text. */
  function put(node, ...children) {
    node.replaceChildren(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  }

  /** Brand line at the top of the paper statement. The ink mark is an image, so it also prints. */
  function paperBrand() {
    return el('p', { class: 'paper-brand' }, el('img', { src: '/assets/mark-ink.svg', alt: '', width: '28', height: '28' }), el('span', { text: 'Vesuna' }));
  }

  function utc(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'unknown';
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }

  async function getJson(path) {
    const response = await fetch(path, { headers: { accept: 'application/json' }, credentials: 'same-origin' });
    const body = await response.json();
    return { ok: response.ok, status: response.status, body };
  }

  function setBuild(build) {
    for (const node of document.querySelectorAll('[data-build]')) node.textContent = build;
  }

  const compact = matchMedia('(max-width: 720px)');
  function fold(label, ...children) {
    return el('details', { class: 'mobile-fold', open: !compact.matches }, el('summary', { text: label }), ...children);
  }
  const footerGroups = Array.from(document.querySelectorAll('footer .footer-links'), (nav) => ({
    nav,
    heading: nav.querySelector('h2'),
    links: [...nav.querySelectorAll('a')],
  }));
  function arrangeFooter() {
    for (const { nav, heading, links } of footerGroups) {
      if (compact.matches) nav.replaceChildren(fold(heading.textContent, ...links));
      else nav.replaceChildren(heading, ...links);
    }
  }
  arrangeFooter();
  compact.addEventListener('change', () => {
    arrangeFooter();
    for (const group of document.querySelectorAll('main details.mobile-fold')) group.open = !compact.matches;
  });

  const button = document.querySelector('.menu-button');
  const nav = document.getElementById('site-nav');
  if (button && nav) {
    const set = (open) => {
      nav.classList.toggle('open', open);
      button.setAttribute('aria-expanded', String(open));
      button.textContent = open ? 'Close menu' : 'Menu';
    };
    document.addEventListener('click', (event) => {
      if (nav.classList.contains('open') && !nav.contains(event.target) && !button.contains(event.target)) set(false);
    });
    nav.closest('header').addEventListener('focusout', (event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) set(false);
    });
    nav.addEventListener('click', (event) => {
      if (event.target.closest('a')) set(false);
    });
    compact.addEventListener('change', () => set(false));
    button.addEventListener('click', () => set(!nav.classList.contains('open')));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && nav.classList.contains('open')) {
        set(false);
        button.focus();
      }
    });
  }

  window.JobBudget = { fold, usd, el, put, utc, getJson, setBuild, paperBrand };
})();
