// Confirm before destructive actions: <form data-confirm="Are you sure?">
document.addEventListener('submit', function (e) {
  var msg = e.target.getAttribute('data-confirm');
  if (msg && !window.confirm(msg)) e.preventDefault();
});
// Auto-submit selects marked data-autosubmit
document.addEventListener('change', function (e) {
  if (e.target.matches('[data-autosubmit]')) e.target.form.submit();
});
// Print button
document.addEventListener('click', function (e) {
  if (e.target.closest('[data-print]')) window.print();
});
// Live count of chosen roles on the sign-up form
(function () {
  var out = document.getElementById('chosen-count');
  if (!out) return;
  function update() {
    var n = document.querySelectorAll('input[name="slot_ids"]:checked').length;
    out.textContent = n === 0 ? 'No roles chosen yet' : n === 1 ? '1 role chosen' : n + ' roles chosen';
  }
  document.addEventListener('change', update);
  update();
})();

// Memorial photos: limit the count and shrink big phone photos in the browser before upload.
(function () {
  var input = document.querySelector('input[data-photos]');
  if (!input) return;
  var max = parseInt(input.getAttribute('data-photos'), 10) || 3;
  var msg = document.querySelector('[data-photos-msg]');
  var form = input.form;
  var MAXDIM = 1800;
  function shrink(file) {
    return new Promise(function (resolve) {
      if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 600 * 1024 || !window.createImageBitmap) return resolve(file);
      createImageBitmap(file).then(function (bmp) {
        var scale = Math.min(1, MAXDIM / Math.max(bmp.width, bmp.height));
        var c = document.createElement('canvas');
        c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        c.toBlob(function (blob) {
          if (!blob || blob.size >= file.size) return resolve(file);
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.85);
      }).catch(function () { resolve(file); });
    });
  }
  input.addEventListener('change', function () {
    msg.textContent = '';
    var files = Array.prototype.slice.call(input.files || []);
    if (files.length > max) { msg.textContent = 'Please choose up to ' + max + ' photos.'; input.value = ''; return; }
    if (!window.DataTransfer) return;
    var btn = form.querySelector('button:not([type=button])');
    if (btn) btn.disabled = true;
    Promise.all(files.map(shrink)).then(function (out) {
      try { var dt = new DataTransfer(); out.forEach(function (f) { dt.items.add(f); }); input.files = dt.files; } catch (e) {}
      var big = out.filter(function (f) { return f.size > 8 * 1024 * 1024; });
      if (big.length) msg.textContent = 'One of these photos is over 8 MB. Please choose a smaller one.';
    }).finally(function () { if (btn) btn.disabled = false; });
  });
})();
