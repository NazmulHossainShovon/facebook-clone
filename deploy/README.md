# Deploy notes — Nginx + systemd (host)

This folder contains drop-in templates to run the backend on a Linux host using `systemd` and Nginx.

Quick steps

1. Build the backend

```bash
cd backend
npm ci
npm run build
```

2. Install systemd unit (adjust paths if your repo is in a different location)

```bash
sudo cp deploy/systemd/facebook-clone-api.service /etc/systemd/system/facebook-clone-api.service
sudo systemctl daemon-reload
sudo systemctl enable --now facebook-clone-api
```

3. Install Nginx config

```bash
sudo cp deploy/nginx/facebook-clone.conf /etc/nginx/conf.d/facebook-clone.conf
sudo nginx -t
sudo systemctl restart nginx
```

4. Firewall (Ubuntu example)

```bash
sudo ufw allow 'Nginx Full'
```

5. Verify

```bash
curl -I http://localhost/
sudo journalctl -u facebook-clone-api -f
sudo tail -f /var/log/nginx/facebook-clone.access.log
```

Notes

- The systemd unit uses `EnvironmentFile=/home/shovon/my-data/projects/facebook-clone/backend/.env`. Edit the unit if your repository is in a different path.
- For production TLS, use `certbot --nginx` or terminate TLS at a load balancer.
- If you prefer `pm2`, run `pm2 start build/index.js --name facebook-clone-api` instead of creating a systemd unit.

Observability (OpenTelemetry)

The API exports traces, metrics and logs over OTLP to `OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://localhost:4318`). The systemd unit preloads `build/instrumentation.js` with `node -r`. Run an OpenTelemetry Collector (the `otelcol-contrib` distribution, which includes tail sampling) on the same host:

```bash
BACKEND_OTLP_ENDPOINT=https://otlp.example.com BACKEND_OTLP_AUTH="Bearer <token>" \
  otelcol-contrib --config deploy/observability/otel-collector.yaml
```

- `deploy/observability/otel-collector.yaml`: receives OTLP on localhost, drops credential headers, tail-samples traces, and forwards everything to your backend. Changing vendors only means changing its `exporters` section.
- `deploy/observability/alerts/flagpilot.rules.yaml`: Prometheus-format alert and recording rules (Prometheus, Mimir or Grafana).
- `deploy/observability/grafana/dashboards/`: the FlagPilot fleet-overview and tenant drill-down dashboards; import them into Grafana.
- Unexpected exceptions go through `reportError()` (`backend/src/observability/errors.ts`): the stack lands on the span and in an error log line, and `flagpilot_errors_total{error_type, error_location}` feeds the dashboards' error panels and the `FlagpilotNewErrorType` alert. Expected client errors (400/404) are not reported.
- For the collector's tail sampler to see every error, set `FLAGPILOT_TRACE_SAMPLE_RATIO_SDK=1` on the API so it doesn't head-sample first.
- Locally, `docker compose up -d lgtm` runs the whole stack with these dashboards and rules (Grafana on http://localhost:3001).
