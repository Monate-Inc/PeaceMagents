# Vendored libraries

`zxing.min.js` is @zxing/library 0.21.3 (Apache-2.0), copied unmodified from
the npm package (`umd/index.min.js`). It is loaded only on the admin page, and
only on browsers without the built-in BarcodeDetector API (iPhone Safari,
Firefox, desktop Chrome on Windows/Linux). Keeping it in the repository means
the admin page runs no third-party hosted scripts.
