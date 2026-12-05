/* landing-fix.js — keep the hero robot playing. One loop, no dead blocks. */
(function () {
  'use strict';
  var stage = document.getElementById('robotStage');
  if (!stage) return;
  var vids = Array.prototype.slice.call(stage.querySelectorAll('video'));
  if (!vids.length) return;

  function current() { return stage.querySelector('video.is-active') || vids[0]; }

  function play(v) {
    if (!v || !v.paused) return;
    var p = v.play();
    if (p && p.catch) p.catch(function () {});
  }

  vids.forEach(function (v) {
    v.muted = true;
    v.defaultMuted = true;
    v.setAttribute('muted', '');
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.loop = true;
    v.setAttribute('preload', vids[0] === v ? 'auto' : 'metadata');
    ['loadeddata', 'canplay'].forEach(function (e) {
      v.addEventListener(e, function () { if (v.classList.contains('is-active')) play(v); });
    });
    v.addEventListener('playing', function () { if (!v.classList.contains('is-active')) v.pause(); });
  });

  play(current());
  document.addEventListener('touchstart', function () { play(current()); }, { passive: true });

  /* refused autoplay on mobile: retry while the tab is visible */
  var tries = 0;
  setInterval(function () {
    if (document.hidden || tries > 40) return;
    var c = current();
    if (c && c.paused) { tries++; play(c); }
  }, 1500);

  /* single frame loop drives the dock state */
  var docked = false;
  function syncDock() {
    var on = window.scrollY > 220;
    if (on === docked) return;
    docked = on;
    stage.classList.toggle('is-docked', on);
  }
  addEventListener('scroll', syncDock, { passive: true });
  syncDock();
})();