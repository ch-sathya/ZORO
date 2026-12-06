'use strict';

(() => {
  const launcher = document.querySelector('.launcher');
  const cards = [...launcher.querySelectorAll('.launcher-card')];
  const current = document.getElementById('launcher-current');
  const previous = document.getElementById('launcher-previous');
  const next = document.getElementById('launcher-next');
  let active = 2;

  function select(index) {
    active = Math.max(0, Math.min(cards.length - 1, index));
    for (const [position, card] of cards.entries()) {
      card.dataset.slot = position - active;
      if (position === active) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
    }
    current.textContent = cards[active].querySelector('strong').textContent;
    previous.disabled = active === 0;
    next.disabled = active === cards.length - 1;
  }

  previous.addEventListener('click', () => select(active - 1));
  next.addEventListener('click', () => select(active + 1));
  launcher.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    select(active + (event.key === 'ArrowRight' ? 1 : -1));
    cards[active].focus({ preventScroll: true });
  });
  for (const [index, card] of cards.entries()) {
    card.addEventListener('focus', () => {
      if (card.matches(':focus-visible')) select(index);
    });
    card.addEventListener('click', () => select(index));
  }

  launcher.querySelector('[data-open="documents"]').addEventListener('click', () => document.getElementById('library-open').click());
  launcher.querySelector('[data-open="studio"]').addEventListener('click', () => document.getElementById('studio-open').click());
  select(active);
})();
