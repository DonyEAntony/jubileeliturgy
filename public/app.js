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
