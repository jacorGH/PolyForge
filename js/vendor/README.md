# js/vendor

three.js r160 lives here so PolyForge works offline. You don't add these files
by hand: the **Fetch offline libraries** GitHub Action (Actions tab → "Fetch
offline libraries" → "Run workflow") downloads them and commits them here. It
also runs by itself the first time `.github/workflows/offline-libs.yml` is pushed.

Until it has run, `js/boot.js` loads the same version from the jsDelivr CDN.
