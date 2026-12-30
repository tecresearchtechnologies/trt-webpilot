# Scripts

- `scripts/verify.ps1` (Windows PowerShell) and `scripts/verify.sh` (POSIX) run the full local verification pipeline: lint, format check, TypeScript build, dashboard build/typecheck, and the complete Vitest suite.

Usage:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify.ps1
```

```bash
bash scripts/verify.sh
```
