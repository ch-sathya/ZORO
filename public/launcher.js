'use strict';

(() => {
  const launcher = document.querySelector('.launcher');
  launcher.querySelector('[data-open="documents"]').addEventListener('click', () => document.getElementById('library-open').click());
  launcher.querySelector('[data-open="studio"]').addEventListener('click', () => document.getElementById('studio-open').click());
})();
