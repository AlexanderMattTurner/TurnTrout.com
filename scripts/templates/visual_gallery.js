// Sequential row loading: row N's <img> elements only get their src set
// once every <img> in row N-1 has either finished loading or errored.
// Keeps fetch parallelism predictable on multi-hundred-row diffs.
(() => {
  const rows = Array.from(document.querySelectorAll('.row'));
  function loadRow(idx) {
    if (idx >= rows.length) return;
    const imgs = Array.from(rows[idx].querySelectorAll('img[data-src]'));
    if (imgs.length === 0) { loadRow(idx + 1); return; }
    let pending = imgs.length;
    const done = () => { if (--pending === 0) loadRow(idx + 1); };
    imgs.forEach(img => {
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      img.src = img.dataset.src;
      img.removeAttribute('data-src');
    });
  }
  loadRow(0);

  const lb = document.getElementById('lb'), lbi = document.getElementById('lbi');
  document.querySelectorAll('.cell a').forEach(a => a.addEventListener('click', e => {
    const img = a.querySelector('img');
    if (!img || !img.src) return;
    e.preventDefault();
    lbi.src = img.src;
    lb.scrollTop = 0;
    lb.classList.add('show');
  }));
  lb.addEventListener('click', () => lb.classList.remove('show'));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') lb.classList.remove('show'); });
})();
