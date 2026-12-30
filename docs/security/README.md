# Security

The authoritative security documentation is [SECURITY.md](../../SECURITY.md), with implementation details in [docs/ARCHITECTURE.md](../ARCHITECTURE.md) (`Security pipeline` section).

Summary:

- Permission levels 0-5 with risk classification (`read`, `navigate`, `interact`, `submit`, `modify_account`, `destructive`).
- Human approval bound to a SHA-256 fingerprint of exact tool arguments; agents cannot self-approve.
- SSRF-safe `UrlGuard` and DNS-pinned `safeFetch`; loopback and private networks blocked by default.
- Path guards, robots.txt, prompt-injection scanning, secret redaction and audit logging.
- Explicitly out of scope: stealth/anti-detection, CAPTCHA bypass, credential vaults.
