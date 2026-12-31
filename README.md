# alienus-browser

Stateless browser worker for Alienus (David's assistant). Each GitHub Actions run is one isolated Chromium (patchright,
headful under Xvfb) driven step by step by Alienus's server. The run input is AES-256-GCM ciphertext; logins, cookies and
files are fetched over TLS with a one-time HMAC token and never logged. Nothing private lives in this repo.
