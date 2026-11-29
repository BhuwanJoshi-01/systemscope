# Discovery: infrastructure

Infrastructure files say which parts exist and how they find each other, even when the code does not.

| file | what it tells you |
|---|---|
| `docker-compose.yml` | `scan --json` lists them under `services`. Each service is a candidate node. `image: postgres:17` means a `database` node; `build: ./api` means the `api` code folder; `ports: ["3000:3000"]` gives the local address (`urls.api: http://127.0.0.1:3000`); `depends_on` and URLs in `environment` (`DATABASE_URL: postgres://db:5432/…`) suggest arrows. |
| Kubernetes manifests, Helm charts | `scan --json` lists plain manifests under `workloads`. `Deployment` names are services, `Service` ports are their addresses, `Ingress` paths are prefixes in front of them. |
| `Dockerfile` | The runtime and its version (`FROM node:20`); the scanner reads these. |
| `.env.example` | **Names** of the settings each service needs: use them in placeholders. Never read real `.env` files. |
| nginx, Caddy, Traefik configs | A gateway node (`kind: gateway`), and the prefixes it routes to each service (`location /api/ { proxy_pass http://api:3000; }`). |
| Terraform | Managed datastores and queues (RDS, ElastiCache, SQS) and their names. |

## Environments

- `local`: what `docker compose up` or the README's setup gives: `kind: local`, `default: true`.
- Shared test or staging environments, when the user names them: `kind: staging`. They ask before any call that changes data.
- Production only when the user asks for it, and then `kind: production`: locked and read-only by default.

Addresses can be plain (`http://127.0.0.1:3000`). Anything with a password is a placeholder (`connections: { db: "${env:DATABASE_URL}" }`).
