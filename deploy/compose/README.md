# Docker Compose deployment

From the repository root (the `docker-compose.yml` lives there):

```bash
cp .env.example .env   # optional: set WEBPILOT_API_TOKEN and other settings
docker compose up --build -d
docker compose logs -f webpilot
```

The service binds `127.0.0.1:4310` on the host, stores persistent state in the `webpilot-data` volume, and drops all Linux capabilities (`cap_drop: ALL`, `no-new-privileges: true`). Set `WEBPILOT_API_TOKEN` in `.env` for deterministic credentials, or read the generated token from the container's `/data/api-token`.

Stop with `docker compose down` (without `-v` to keep data). Set `WEBPILOT_HEADLESS=false` only when you provide a display for manual browser sign-in.
