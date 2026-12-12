# Local AWS deployment practice

This repo's backend (`backend/`) can be deployed to an **AWS-like environment that runs entirely on this laptop**. Nothing here touches real AWS or costs money. The point is to practise the real deployment skills: packaging, infrastructure as code, servers, networking and security.

Each part below maps to an AWS service:

| Local | Plays the role of |
|---|---|
| Docker image `fb-backend:prod` | What you'd push to ECR or run on EC2 |
| LocalStack | AWS APIs (S3, SES, Lambda, IAM, STS) |
| Terraform in `deploy/terraform/local` | Infrastructure as code for those AWS resources |
| Multipass VM `api-server` | An EC2 instance (about a `t3.small`) |
| Compose port bindings + `ufw` on the VM | Security groups |

```
Your laptop / browser
        │  only 22 (SSH) and 80 (HTTP) are open: ufw
        ▼
┌─ VM "api-server" 10.97.0.206 (fake EC2) ─┐
│  nginx :80  →  Node app :4000 (pm2)      │  starts on boot (systemd)
└──────────────────────────────────────────┘
        │  outgoing only, to 10.97.0.1 (the laptop as seen from the VM)
        ▼
Laptop (Docker): MongoDB · Redis · LocalStack (S3)   ← not reachable from Wi-Fi
                       ▲
             Terraform manages the S3 bucket
```

---

## The 5-step path

| Step | What | Status |
|---|---|---|
| 1 | Production Docker image | ✅ done |
| 2 | Local stack: LocalStack + Mongo + Redis (Docker Compose) | ✅ done |
| 3 | Terraform for the AWS resources | ✅ done |
| 4 | Fake EC2: VM with SSH keys, pm2, systemd, nginx, firewall | ✅ done |
| 5 | Automated deploys (GitHub Actions run locally with `act`), then a second VM behind nginx | ⏳ next |

### Step 1: production Docker image

**Files:** `backend/Dockerfile`, `backend/.dockerignore`

`npm run dev` (ts-node-dev: file watching, reloads, TypeScript at runtime) is for development only. A server runs compiled JavaScript.

- **Two-stage build.** The `build` stage installs everything and runs `tsc`; the `runtime` stage gets only `build/` plus production dependencies. TypeScript, jest and eslint never reach the final image.
- **`package*.json` is copied before the source**, so Docker reuses the slow `npm ci` layer when only code changes. A rebuild after a code change takes about 30 seconds instead of minutes.
- **Node 22** (it was Node 17, which no longer gets security fixes). It runs as the **`node` user, not root**.
- **`.dockerignore` excludes `.env` and `.env.*`.** Before this change, secrets were being baked into the image. Settings are now passed in when the container starts.

Lessons learned while building:
- `npm ci` failed on a **peer dependency conflict**: `@typegoose/typegoose@11` declares support for `mongoose ~7.8`, but the project uses `mongoose 8`. The old Dockerfile hid this with `--force`. We use `--legacy-peer-deps`, which installs exactly what `package-lock.json` says. **Proper fix, still to do:** upgrade typegoose to 12.
- `tsc` ran out of memory at Node's default heap of about 1.5 GB, so the build sets `NODE_OPTIONS=--max-old-space-size=2560`.

Build (capped at 3 GB of RAM):
```bash
cd backend
DOCKER_BUILDKIT=0 docker build --memory 3g --memory-swap 3g -t fb-backend:prod .
```

### Step 2: local stack with LocalStack (fake AWS)

**Files:** `docker-compose.local-aws.yaml`, plus small code changes in `backend/src/services/s3Service.ts` and `backend/src/routers/s3Router.ts`

| Service | Purpose | RAM cap | Published on |
|---|---|---|---|
| `localstack` | S3, SES, Lambda, IAM, STS on port 4566 | 1 GB | `127.0.0.1` and `10.97.0.1` |
| `mongo` | MongoDB 8 (WiredTiger cache 0.25 GB) | 768 MB | `10.97.0.1` only |
| `redis` | Redis (BullMQ queues, cache) | 256 MB | `10.97.0.1` only |
| `api` | The production image (optional; the VM runs the API now) | 768 MB | `0.0.0.0:4000`: all interfaces, see follow-ups |

- **One setting redirects every AWS call:** `AWS_ENDPOINT_URL=http://localstack:4566`. The AWS SDK v3 reads it automatically, with no code change. On real AWS you remove it.
- **S3 path style.** The SDK puts the bucket in the hostname by default (`bucket.localstack:4566`), which Docker can't resolve. Both S3 clients now set `forcePathStyle: Boolean(process.env.AWS_ENDPOINT_URL)`. That's false on real AWS, so production behaviour doesn't change.
- **Containers find each other by service name** (`mongo`, `redis`, `localstack`), not `localhost`. Inside a container, `localhost` means that container.

Lessons learned:
- **The app requires settings at startup:** AWS keys, `AWS_S3_BUCKET`, and `GOOGLE_CLIENT_ID`/`SECRET` for passport. Locally these are placeholders, so Google login doesn't work.
- **Inconsistent config names:** `backend/src/utils/redis.ts` reads only `REDIS_URL`, while the queues read `REDIS_URL` or `REDIS_HOST`/`REDIS_PORT`. Set both.
- `uploadStreamToS3` returns a hardcoded `*.amazonaws.com` URL instead of the real location. It's harmless, but it's an environment assumption in the code.
- Never publish a port as `"27017:27017"`. That means `0.0.0.0`: open on Wi-Fi too. Every port here is bound to a specific address, and that was verified from both sides.

**LocalStack needs a free auth token** (from app.localstack.cloud). It lives in the git-ignored root `.env` as `LOCALSTACK_AUTH_TOKEN=...`, which Compose reads automatically. Never commit it.

### Step 3: Terraform

**Files:** `deploy/terraform/local/providers.tf`, `deploy/terraform/local/main.tf`, `deploy/terraform/local/.terraform.lock.hcl`

- `providers.tf` is **where** "AWS" is: the AWS provider pointed at `localhost:4566`, with fake keys and path-style S3. For real AWS, swap only this file.
- `main.tf` is **what** should exist: the `fb-clone-uploads` bucket (tagged) and a public access block.
- `.terraform.lock.hcl` pins the provider version, like `package-lock.json`. It **is** committed. `.terraform/`, `*.tfstate*` and `*.tfplan` are git-ignored; state can contain secrets.

Lessons learned:
- **Import.** The bucket was first created by hand, so Terraform wanted to create it again. `terraform import aws_s3_bucket.uploads fb-clone-uploads` adopted it.
- **Drift.** After the import, the plan showed `~ update in-place`: the hand-made bucket had no tags. Terraform detects the difference between code and reality.
- **Plan to a file, then apply that file** (`-out=plan.tfplan`), so exactly what you reviewed is what gets applied.
- **LocalStack forgets everything when it restarts.** Terraform notices (`has been deleted`) and one `terraform apply` recreates everything.

### Step 4: the fake EC2 server

**What's on the VM** (set up over SSH; nothing on the VM is in this repo except the nginx config):

| Piece | Details |
|---|---|
| VM | Multipass `api-server`, Ubuntu 24.04, 2 CPU / 2 GB RAM / 10 GB disk, IP `10.97.0.206` |
| SSH | Practice-only key `~/.ssh/fb-practice` (ed25519). Password login is refused. The host fingerprint was checked through `multipass exec` before trusting it. |
| Node | v22 from NodeSource's apt repo, verified with its signing key (`signed-by=`) |
| App | `/home/ubuntu/app`: `build/`, `package*.json`, `public/`, `openapi/`, production `node_modules` |
| Settings | `/home/ubuntu/app/.env`, `chmod 600`, created **on the server**. It points at `10.97.0.1` for Mongo, Redis and LocalStack. |
| Process manager | pm2 app `api` (`--max-memory-restart 600M`), started on boot by systemd unit `pm2-ubuntu` (runs as `ubuntu`, not root) |
| Reverse proxy | nginx on port 80 → `127.0.0.1:4000`, using `deploy/nginx/facebook-clone.conf` unchanged |
| Firewall | `ufw`: deny incoming by default; allow 22 and 80. Port 4000 is not reachable from outside. |

Lessons learned:
- **Security groups:** Mongo and Redis are published only on `10.97.0.1`, the VM network. Tests: reachable from the VM, closed on the Wi-Fi address `192.168.0.102`. The same test caught LocalStack open on Wi-Fi, and it was fixed.
- **The repo's `deploy/systemd/facebook-clone-api.service`** has laptop paths hardcoded and no `User=` line, so it would run the app as root. `pm2 startup` is used instead.
- **Allow SSH before enabling the firewall**, or you lock yourself out.
- **Reboot test:** after `sudo systemctl reboot`, nginx, pm2 and the app were back with no manual steps in about 15 seconds.

**Deploying a new version** (the manual flow that step 5 will automate):
```bash
# 1. build the image (see step 1), then take build/ out of it
R=$(mktemp -d)
cid=$(docker create fb-backend:prod); docker cp $cid:/app/build $R/build; docker rm $cid
cp backend/package.json backend/package-lock.json $R/; cp -r backend/public backend/openapi $R/

# 2. copy to the server (never overwrites the server's .env)
rsync -az --delete --exclude node_modules --exclude .env \
  -e "ssh -i ~/.ssh/fb-practice" $R/ ubuntu@10.97.0.206:app/

# 3. install production dependencies and restart
ssh -i ~/.ssh/fb-practice ubuntu@10.97.0.206 \
  'cd ~/app && npm ci --omit=dev --legacy-peer-deps && pm2 restart api && pm2 save'

# 4. check
curl -I http://10.97.0.206/
```

---

## Starting and stopping

**Start everything** (in about this order):
```bash
export DOCKER_API_VERSION=1.44   # this machine's Docker Compose (v2.3.3) is older than Docker 29 accepts
multipass start api-server        # check the IP with: multipass list
docker compose -f docker-compose.local-aws.yaml up -d --no-deps localstack mongo redis
cd deploy/terraform/local && terraform apply   # recreate the bucket (LocalStack forgets on restart)
curl -I http://10.97.0.206/                    # the app starts itself on the VM
```

**Stop everything** (frees about 2–3 GB of RAM):
```bash
multipass stop api-server
docker stop la-localstack la-mongo la-redis la-api
sudo snap stop multipass   # optional: Multipass's own service uses ~335 MB
```

**Useful commands:**
```bash
ssh -i ~/.ssh/fb-practice ubuntu@10.97.0.206   # log in to the "EC2"
pm2 status ; pm2 logs api                      # on the VM: app status and logs
sudo ufw status verbose                        # on the VM: firewall rules
sudo tail -f /var/log/nginx/facebook-clone.access.log
docker exec la-localstack awslocal s3 ls s3://fb-clone-uploads --recursive
```

## RAM budget (15.6 GB machine, kept under 90%)

| Part | Typical RAM |
|---|---|
| VM (capped at 2 GB) | ~0.5 GB used inside |
| LocalStack | ~0.4 GB (cap 1 GB) |
| Mongo + Redis | ~0.12 GB |
| Docker image build | peaks ~2.5 GB (capped at 3 GB) |
| Terraform | ~0.2 GB while running |

Heavy commands run under `~/.local/bin/memcap` or with Docker memory caps.

## Known follow-ups

- Upgrade `@typegoose/typegoose` to 12 (supports mongoose 8), then drop `--legacy-peer-deps`.
- Make `utils/redis.ts` read `REDIS_HOST`/`REDIS_PORT` like the queues, so there's one way to configure Redis.
- Return the real S3 location from `uploadStreamToS3` instead of a hardcoded `amazonaws.com` URL.
- The repo's `docker-compose.yaml` `api` service still mounts the source into `/app` (a dev setup) and points at a missing `./frontend` folder.
- Bind the optional `api` service in `docker-compose.local-aws.yaml` to `127.0.0.1:4000`. It's still `"4000:4000"`, which is open on Wi-Fi whenever that container runs.
- Rotate the LocalStack token, which was shared in a chat.
