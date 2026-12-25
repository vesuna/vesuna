// Replaces each native dropdown with a list drawn in the site's own style.
// The <select> stays in the page as the value the forms read, so nothing else has to change.
(() => {
  let count = 0;

  const enhance = (select) => {
    if (select.dataset.vselect || select.multiple) return;
    select.dataset.vselect = 'on';
    const id = `vselect-${++count}`;
    const label = select.labels?.[0] ?? null;
    if (label && !label.id) label.id = `${id}-label`;

    const wrap = document.createElement('div');
    wrap.className = 'vselect';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vselect-button';
    button.id = `${id}-button`;
    button.setAttribute('role', 'combobox');
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', `${id}-list`);
    const value = document.createElement('span');
    value.className = 'vselect-value';
    value.id = `${id}-value`;
    button.append(value);
    if (label) button.setAttribute('aria-labelledby', `${label.id} ${value.id}`);
    const described = select.getAttribute('aria-describedby');
    if (described) button.setAttribute('aria-describedby', described);
    const list = document.createElement('ul');
    list.className = 'vselect-list';
    list.id = `${id}-list`;
    list.setAttribute('role', 'listbox');
    list.tabIndex = -1;
    if (label) list.setAttribute('aria-labelledby', label.id);
    list.hidden = true;
    wrap.append(button, list);
    select.after(wrap);
    select.hidden = true;
    select.parentElement.classList.add('has-vselect');

    let active = -1;
    let typed = '';
    let typedAt = 0;
    const items = () => [...list.children];

    const mark = (index) => {
      active = index;
      for (const [i, item] of items().entries()) item.classList.toggle('is-active', i === index);
      const item = items()[index];
      if (item) {
        button.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
      } else button.removeAttribute('aria-activedescendant');
    };

    const sync = () => {
      value.textContent = select.selectedOptions[0]?.text ?? '';
      button.disabled = select.disabled;
      for (const [i, item] of items().entries()) item.setAttribute('aria-selected', String(i === select.selectedIndex));
    };

    const build = () => {
      list.replaceChildren(
        ...[...select.options].map((option, i) => {
          const item = document.createElement('li');
          item.id = `${id}-option-${i}`;
          item.setAttribute('role', 'option');
          item.textContent = option.text;
          if (option.disabled) item.setAttribute('aria-disabled', 'true');
          return item;
        }),
      );
      sync();
    };

    const close = () => {
      if (list.hidden) return;
      list.hidden = true;
      wrap.classList.remove('is-open', 'opens-up');
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-activedescendant');
    };

    const open = () => {
      if (!list.hidden || button.disabled || !select.options.length) return;
      sync();
      list.hidden = false;
      wrap.classList.add('is-open');
      button.setAttribute('aria-expanded', 'true');
      // Open upward when the list would run past the bottom of the screen and there is more room above.
      const box = button.getBoundingClientRect();
      const below = window.innerHeight - box.bottom;
      wrap.classList.toggle('opens-up', below < list.offsetHeight + 12 && box.top > below);
      mark(Math.max(select.selectedIndex, 0));
    };

    const choose = (index) => {
      const option = select.options[index];
      if (!option || option.disabled) return;
      const changed = select.selectedIndex !== index;
      select.selectedIndex = index;
      sync();
      close();
      if (changed) {
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };

    const step = (from, by) => {
      const all = select.options;
      for (let i = from + by; i >= 0 && i < all.length; i += by) if (!all[i].disabled) return i;
      return from;
    };

    button.addEventListener('click', () => (list.hidden ? open() : close()));
    button.addEventListener('keydown', (event) => {
      const last = select.options.length - 1;
      if (list.hidden) {
        if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
          event.preventDefault();
          open();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        mark(step(active, 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        mark(step(active, -1));
      } else if (event.key === 'Home') {
        event.preventDefault();
        mark(step(-1, 1));
      } else if (event.key === 'End') {
        event.preventDefault();
        mark(step(last + 1, -1));
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        choose(active);
      } else if (event.key === 'Tab') {
        choose(active);
      } else if (event.key.length === 1) {
        // Typing letters jumps to the first option that starts with them.
        const now = Date.now();
        typed = now - typedAt > 700 ? event.key : typed + event.key;
        typedAt = now;
        const found = [...select.options].findIndex((o) => !o.disabled && o.text.toLowerCase().startsWith(typed.toLowerCase()));
        if (found >= 0) mark(found);
      }
    });
    list.addEventListener('pointermove', (event) => {
      const index = items().indexOf(event.target.closest('li'));
      if (index >= 0 && index !== active && !select.options[index].disabled) mark(index);
    });
    // Keep focus on the button while an option is pressed.
    list.addEventListener('pointerdown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => {
      const index = items().indexOf(event.target.closest('li'));
      if (index >= 0) choose(index);
    });
    button.addEventListener('blur', close);
    document.addEventListener('pointerdown', (event) => {
      if (!wrap.contains(event.target)) close();
    });
    if (label)
      label.addEventListener('click', (event) => {
        event.preventDefault();
        button.focus();
      });
    select.addEventListener('change', sync);
    select.form?.addEventListener('reset', () => setTimeout(sync));
    new MutationObserver(build).observe(select, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['disabled', 'label'],
    });
    build();
  };

  const run = () => {
    for (const select of document.querySelectorAll('select')) enhance(select);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
