/* landing-fix.js — keep the hero robot playing. One loop, no dead blocks. */
(function () {
  'use strict';
  var stage = document.getElementById('robotStage');
  if (!stage) return;
  var vids = Array.prototype.slice.call(stage.querySelectorAll('video'));
  if (!vids.length) return;

  /* load the hero video only when the stage is actually shown (it is display:none on phones) */
  function shown() { return getComputedStyle(stage).display !== 'none'; }
  function attach() {
    if (!shown()) return false;
    vids.forEach(function (v) {
      var src = v.getAttribute('data-src');
      if (src && !v.getAttribute('src')) { v.setAttribute('preload', 'auto'); v.src = src; }
    });
    return true;
  }
  if (!attach()) {
    addEventListener('resize', function onR() { if (attach()) { removeEventListener('resize', onR); play(current()); } });
  }

  function current() { return stage.querySelector('video.is-active') || vids[0]; }

  function play(v) {
    if (!v || !v.paused || !v.getAttribute('src')) return;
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
    if (v.getAttribute('src')) v.setAttribute('preload', vids[0] === v ? 'auto' : 'metadata');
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