# Local AWS deployment practice

This repo's backend (`backend/`) can be deployed to an **AWS-like environment that runs entirely on this laptop**. Nothing here touches real AWS or costs money. The point is to practise the real deployment skills: packaging, infrastructure as code, servers, networking and security.

Each part below maps to an AWS service:

| Local | Plays the role of |
|---|---|
| Docker image `fb-backend:prod` | What you'd push to ECR or run on EC2 |
| LocalStack | AWS APIs (S3, SES, Lambda, IAM, STS) |
| Terraform in `deploy/terraform/local` | Infrastructure as code for those AWS resources |
| Multipass VMs `api-server` and `api-server-2` | EC2 instances (about a `t3.small` each) |
| `deploy/cloud-init/api-server.yaml.tftpl` | EC2 `user_data`: the setup recipe a new server runs on first boot |
| Terraform in `deploy/terraform/vm` | Terraform `aws_instance`: creates and deletes the server from code |
| Compose port bindings + `ufw` on the VM | Security groups |
| nginx container `la-lb` on `127.0.0.1:8080` | An Application Load Balancer (ALB) in front of the EC2 instances |
| Ansible in `deploy/ansible` | Configuration management: sets up and fixes the servers' insides over SSH (like Ansible on EC2, or AWS Systems Manager) |
| GitHub Actions + a self-hosted runner in the VM | A CI/CD pipeline (like CodePipeline + the CodeDeploy agent) |

```
git push origin dev ──► GitHub: build + test on GitHub's machine
                                   │ release (artifact)
                                   ▼
                        a runner inside EACH VM picks up its own deploy job
                        (they connect out to GitHub; nothing is opened inbound)

Your laptop / browser ──► load balancer http://127.0.0.1:8080 (la-lb, takes turns, skips a broken VM)
        │  only 22 (SSH) and 80 (HTTP) are open on the VMs: ufw
        ▼
┌─ VM "api-server" 10.97.0.67 ──┐   ┌─ VM "api-server-2" 10.97.0.108 ──────────┐
│  nginx :80 → Node :4000 (pm2) │   │  same: both built by Terraform + recipe   │
└───────────────────────────────┘   └───────────────────────────────────────────┘
        │  outgoing only, to 10.97.0.1 (the laptop as seen from the VM)
        ▼
Laptop (Docker): MongoDB · Redis · LocalStack (S3)   ← not reachable from Wi-Fi
                       ▲
             Terraform manages the S3 bucket
```

---

## The practice path

| Step | What | Status |
|---|---|---|
| 1 | Production Docker image | ✅ done |
| 2 | Local stack: LocalStack + Mongo + Redis (Docker Compose) | ✅ done |
| 3 | Terraform for the AWS resources | ✅ done |
| 4 | Fake EC2: VM with SSH keys, pm2, systemd, nginx, firewall | ✅ done |
| 5 | Automated deploys: push to `dev` → GitHub builds and tests → runner in each VM deploys | ✅ done |
| 6 | Server as code: rebuild a VM with one command (cloud-init + Terraform) | ✅ done |
| 7 | Load balancer: one address in front of both VMs | ✅ done |
| 8 | Ansible: secrets and server fixes from a re-runnable playbook | ✅ done |
| 9 | Dub workers: web VMs behind the load balancer, dubs on their own VM | ✅ done (load-tested) |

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

**What's on the VM.** This server was first set up by hand over SSH. Since step 6 the same setup comes from the cloud-init recipe, and the hand-made VM was deleted and rebuilt by Terraform.

| Piece | Details |
|---|---|
| VM | Multipass `api-server`, Ubuntu 24.04, 2 CPU / 2 GB RAM / 10 GB disk. The IP changes when it's rebuilt: `terraform -chdir=deploy/terraform/vm output vms` |
| SSH | Practice-only key `~/.ssh/fb-practice` (ed25519). Password login is refused. The host fingerprint was checked through `multipass exec` before trusting it. |
| Node | v22 from NodeSource's apt repo, verified with its signing key (`signed-by=`) |
| App | `/home/ubuntu/app`: `build/`, `package*.json`, `public/`, `openapi/`, production `node_modules` |
| Settings | `/home/ubuntu/app/.env`, `chmod 600`. It points at `10.97.0.1` for Mongo, Redis and LocalStack. Source: `deploy/ansible/files/vm.env.vault` (encrypted, see step 8). |
| Process manager | pm2 app `api` (`--max-memory-restart 600M`), started on boot by systemd unit `pm2-ubuntu` (runs as `ubuntu`, not root) |
| Reverse proxy | nginx on port 80 → `127.0.0.1:4000`, using `deploy/nginx/facebook-clone.conf` unchanged |
| Firewall | `ufw`: deny incoming by default; allow 22 and 80. Port 4000 is not reachable from outside. |

Lessons learned:
- **Security groups:** Mongo and Redis are published only on `10.97.0.1`, the VM network. Tests: reachable from the VM, closed on the Wi-Fi address `192.168.0.102`. The same test caught LocalStack open on Wi-Fi, and it was fixed.
- **The repo's `deploy/systemd/facebook-clone-api.service`** has laptop paths hardcoded and no `User=` line, so it would run the app as root. `pm2 startup` is used instead.
- **Allow SSH before enabling the firewall**, or you lock yourself out.
- **Reboot test:** after `sudo systemctl reboot`, nginx, pm2 and the app were back with no manual steps in about 15 seconds.

**Deploying a new version by hand** (what step 5 automates; still handy if GitHub is down):
```bash
IP=10.97.0.67   # the VM to deploy to; current IPs: terraform -chdir=deploy/terraform/vm output vms

# 1. build the image (see step 1), then take build/ out of it
R=$(mktemp -d)
cid=$(docker create fb-backend:prod); docker cp $cid:/app/build $R/build; docker rm $cid
cp backend/package.json backend/package-lock.json $R/; cp -r backend/public backend/openapi $R/

# 2. copy to the server (never overwrites the server's .env)
rsync -az --delete --exclude node_modules --exclude .env \
  -e "ssh -i ~/.ssh/fb-practice" $R/ ubuntu@$IP:app/

# 3. install production dependencies and restart
ssh -i ~/.ssh/fb-practice ubuntu@$IP \
  'cd ~/app && npm ci --omit=dev --legacy-peer-deps && pm2 restart api && pm2 save'

# 4. check
curl -I http://$IP/
```

### Step 5: automated deploys with GitHub Actions

**Files:** `.github/workflows/deploy-local.yml` (and `.github/workflows/node.js.yml`, now manual-only)

The plan was to run GitHub Actions locally with `act`. Instead, the real GitHub runs the pipeline and deploys to the VM on this laptop.

**The problem:** GitHub's machines are on the internet, and the VMs (`10.97.0.x`) are private addresses inside the laptop, behind the home router. GitHub can't SSH in.

**The solution: a self-hosted runner.** GitHub's runner program runs **inside the VM** and keeps an **outgoing** HTTPS connection to GitHub, asking "any jobs for me?". No port is opened and `ufw` is unchanged. This is how companies deploy to private servers; AWS's CodeDeploy agent works the same way.

```
push to dev (only changes in backend/ or the workflow)
  │
  ├─ job 1 "Build and test" on ubuntu-latest (GitHub's machine, uses no laptop RAM)
  │     throwaway Mongo + Redis containers → npm ci → tsc → 132 tests
  │     → upload the release: build/ public/ openapi/ package*.json (kept 3 days)
  │
  └─ job 2 "Deploy", once per VM: vm-1 and vm-2 (only if job 1 passed), environment local-vm
        download release → rsync into ~/app (never touches .env or node_modules)
        → npm ci --omit=dev → pm2 restart api (or start it, on a brand-new VM) && pm2 save
        → health check through nginx for up to 30 s (fails the deploy and prints pm2 logs if not up)
```

| Piece | Details |
|---|---|
| Runners | v2.339.0 in `/home/ubuntu/actions-runner` (checksum verified), one per VM: `api-server` (label `vm-1`) and `api-server-2` (label `vm-2`), both also `local-vm`. About 50 MB RAM each while idle. |
| Service | systemd unit `actions.runner.NazmulHossainShovon-facebook-clone.<vm name>`, runs as `ubuntu`, starts on boot |
| GitHub environment | `local-vm`, which accepts the `dev` branch only (Settings → Environments) |
| Re-run by hand | Actions tab → "Deploy backend to local VM" → Run workflow |

**Safety, because the repo is public.** A self-hosted runner runs whatever a workflow tells it to, on this machine. On a public repo, a stranger could open a pull request from a fork that tries to run code on it. Guards:
- The deploy workflow has **no `pull_request` trigger**, only `push` to `dev` (and manual runs), which need write access.
- The runner lives **in the VM**, not on the laptop, so the worst case is contained in a throwaway VM.
- The `local-vm` environment refuses any branch except `dev`.
- **The old `node.js.yml` was disabled** (now `workflow_dispatch` only). It used plain `runs-on: self-hosted`, which matches **any** self-hosted runner. A push to `main` would have sent it, and the `PROD_ENV_FILE` secret, to this VM. Lesson: labels decide which machine gets which job.
- The runner was registered with a one-time token piped straight from `gh` into `config.sh`, so it was never printed or saved.

Lessons learned (the first two runs failed, which is "works on my machine" caught by CI):
- **Run 1: `Missing AWS environment variables for SES`.** `awsSes.ts`, `s3Service.ts`, `s3Router.ts` and `lambdaService.ts` throw as soon as they're loaded if AWS variables are missing. On the laptop, `backend/.env` filled them in silently. Fix: placeholder values in the test step. To find them all at once, run the tests from a folder with no `.env`.
- **Run 2: 98 tests timed out with `ECONNREFUSED 127.0.0.1:6379`.** The tests need a real Redis (BullMQ, rate limits). The laptop has a system Redis on 127.0.0.1:6379, which hid this. Fix: a `redis` service container.
- **Build once, deploy the same files.** The VM never compiles; it only installs production dependencies. That matters on a 2 GB VM, since `tsc` alone needs about 2.5 GB.
- `concurrency: deploy-local-vm` means two quick pushes can't deploy over each other.
- If the VM or laptop is off when you push, the deploy job waits in the queue and runs once the runner is back (it gives up after about 24 hours).
- **One label per server.** With two VMs both labelled only `local-vm`, GitHub hands the single deploy job to whichever runner is free, so only one VM gets the update. A `matrix` over `vm-1`/`vm-2` makes one job per VM. `fail-fast: false` means one broken VM doesn't stop the other from updating.

### Step 6: the server as code (rebuild it with one command)

Step 4's server was set up by hand, so losing it meant redoing everything from memory. Now **both** servers are built from files in the repo, and nothing is hand-made:

| File | What it does |
|---|---|
| `deploy/cloud-init/api-server.yaml.tftpl` | **The recipe.** Runs on the VM's first boot: Node 22 (NodeSource key fingerprint checked), pm2 started by systemd, nginx with `deploy/nginx/facebook-clone.conf`, ufw (22 and 80 only), SSH key login only, runner download with checksum. On AWS this is `user_data`. |
| `deploy/terraform/vm/` | **The builder.** One VM per line in the `vms` list (`api-server` = `vm-1`, `api-server-2` = `vm-2`); add a line to add a server. `terraform apply` builds them with the recipe; `terraform destroy` deletes them. It also trusts each new VM's SSH key (read through Multipass) and writes the server lists for the load balancer and Ansible. The `vms` output gives each VM's IP, `ssh` command and bootstrap command. |
| `deploy/ansible/bootstrap.yml` | **The secrets step** (step 8). Puts the decrypted `.env` in place and registers the deploy runner. It replaced the first version, a shell script (`bootstrap-vm.sh`). |

Rebuild one server from nothing (about 5 minutes):
```bash
cd deploy/terraform/vm
terraform destroy -target='terraform_data.vm["api-server-2"]'   # just this one; leave -target off for all
terraform apply
cd ../../ansible && ansible-playbook bootstrap.yml --limit api-server-2   # secrets + runner
docker exec la-lb nginx -s reload                                # the load balancer picks up the new IP
gh workflow run deploy-local.yml --ref dev                       # puts the app on it
```

- **Secrets aren't in the recipe or in Terraform.** The recipe is committed and Terraform state is a plain file, so `.env` and the runner token go in through the separate script.
- **Change the recipe, get a new server.** cloud-init only runs on the first boot, so Terraform's `triggers_replace` includes the recipe's SHA-256. Edit it, and `plan` says "must be replaced". Rebuild servers; don't patch them by hand.
- **The app isn't in the recipe.** The recipe builds the server; CI/CD puts the app on it.

Lessons learned:
- **The community Multipass provider was broken.** `larstobi/multipass` 1.4.3 reads the name from `Launched: api-server-2 in zone1` (Multipass 1.17 added zones) and looks for a VM called "api-server-2 in zone1". The VM got created, but Terraform lost track of it. Found by reading the provider's source. Replaced with Terraform's built-in `terraform_data`, which runs `multipass launch`/`multipass delete`. The trade-off: Terraform no longer notices if someone changes the VM by hand.
- **Terraform templates read `${...}` everywhere, even in comments.** Write `$${...}` for a literal one, and use `$VAR` (no braces) in shell code.
- **Multipass is a snap and can't read `/tmp`,** so the rendered recipe is written to `deploy/terraform/vm/rendered/` (git-ignored).
- **Testing the rebuild found a real bug.** pm2's boot service was enabled but not started. The first deploy job then started pm2 itself, and the GitHub runner **kills every process a job started when the job ends**. The health check passed, then the site went to 502. Fix: `systemctl enable --now pm2-ubuntu`. Lesson: check again after the deploy has finished, not only during it.
- **Deploys must work on old and new servers** (idempotent): restart the app if it's running, start it if it isn't.
- **Going from one VM to a list without rebuilding.** The code used `for_each` over a list. Terraform would then have seen the old single VM as "deleted" and the list entry as "new". Two `moved` blocks tell it they're the same VM under a new address, so `plan` showed "has moved" instead of a rebuild.
- **Replacing the hand-made server.** Terraform can't build a VM with a name that's already taken, so the old `api-server` was deleted first. Nothing was lost: its settings were already in `deploy/vm.env`, and a deploy put the app back. Its IP changed from `10.97.0.206` to `10.97.0.67`.

### Step 7: load balancer (one address for both VMs)

Before this, a request only reached the VM whose IP you used. If that VM went down, its users got errors even though the other VM was fine.

**Files:** `deploy/lb/nginx-lb.conf`, the `lb` service in `docker-compose.local-aws.yaml`, and `local_file.lb_upstreams` in `deploy/terraform/vm/main.tf`

- **One address:** `http://127.0.0.1:8080` (laptop only, like the other services). It runs nginx 1.30 (stable) in the `la-lb` container, using about 9 MB.
- **Normal requests take turns** (round robin) between the VMs.
- **A broken VM is skipped.** A failed request (connection error, timeout, 502/503/504) is retried on the other VM, and a VM that fails twice is left out for 10 seconds (a passive health check).
- **Every reply says which VM answered:** `curl -sI http://127.0.0.1:8080/ | grep X-Served-By`
- **Terraform writes the server list** (`deploy/terraform/vm/rendered/lb/upstreams.conf`) from the VMs it built, because their IPs change on every rebuild. After rebuilding a VM: `terraform apply`, then `docker exec la-lb nginx -s reload`.
- **Socket.io is sticky:** `/socket.io/` goes by client IP (`ip_hash`), because one connection is several requests that must reach the same server.

Tested: 6 requests alternated vm-1, vm-2, vm-1… With vm-2's app stopped (502 directly), every request through the load balancer still got 200. Those that hit vm-2 were retried on vm-1 (`X-Served-By: 10.97.0.108:80, 10.97.0.67:80`). Once vm-2 was back, the turns resumed within seconds.

Lessons learned:
- **Every request went to vm-1 at first.** nginx runs one worker process per CPU (8 here), and **each worker kept its own turn counter**. Each new connection landed on a fresh worker whose first turn was vm-1. Fix: `zone` (shared memory) in each upstream, so all workers share the counter and the list of failed servers.
- **The fix didn't show up.** Docker had mounted the single file, and Terraform writes a **new file** on every change, so the container kept seeing the old one. Fix: mount the **folder** (`rendered/lb/`) instead of the file.
- **Socket.io across two servers:** sticky routing keeps each connection on one VM, but an event sent on vm-1 doesn't reach users connected to vm-2. That needs the Socket.io Redis adapter (see follow-ups).

### Step 8: Ansible (fix and update servers without rebuilding them)

Terraform **creates** the servers and cloud-init sets them up **once**, on first boot. Ansible **keeps** them set up: you describe how a server should look, and it checks each item over SSH and only changes what's wrong. Running it twice changes nothing the second time.

**Files:** `deploy/ansible/` (run everything from that folder)

| File | What it does |
|---|---|
| `ansible.cfg` | Settings: where the server list is, the SSH rules, the vault password file |
| `bootstrap.yml` | The playbook: puts the app's `.env` on every VM and registers and starts its deploy runner |
| `files/vm.env.vault` | The app's settings, **encrypted** (AES256). Safe in git. Has `PAGEBOT_ENCRYPTION_KEY` since 2026-12-29: the backend runs with `NODE_ENV=production` and won't start without it (see the PageBot README, "separate secrets"). The VMs pick it up on the next playbook run; at startup the backend re-encrypts any Page tokens saved with the old `JWT_SECRET`. |
| `.vault-pass` | The password that unlocks the vault. **Git-ignored, `chmod 600`. Keep a backup somewhere safe: without it the vault can't be opened.** |
| `../terraform/vm/rendered/ansible/hosts.yml` | The server list ("inventory"), written by Terraform because the IPs change on rebuild |

```bash
cd deploy/ansible
ansible api_servers -m ping                        # can I reach every VM?
ansible-playbook bootstrap.yml --check --diff      # dry run: what WOULD change
ansible-playbook bootstrap.yml                     # do it, on every VM
ansible-playbook bootstrap.yml --limit api-server  # just one VM
ansible-vault edit files/vm.env.vault              # change the app's settings, then run the playbook
```

- **The token is never shown.** The laptop asks GitHub for the one-time runner token (`delegate_to: localhost`), and `no_log` hides it in the output.
- **Each step checks first.** The runner is only registered if it isn't already, and the service is only installed if it's missing.
- **Changed settings restart the app**, through a "handler" that only runs when `.env` actually changed.

Tested:
- **Fixing a server by hand-edit:** `.env` on vm-2 was made readable by everyone (`644`). The dry run showed `-mode 0644 / +mode 0600`. The real run fixed **only vm-2** and restarted its app; vm-1 reported `changed=0`, and the site stayed up.
- **Full rebuild with Terraform + Ansible only:**
  1. `terraform destroy` on vm-2: the site stayed up through the load balancer.
  2. `terraform apply`: a new VM at a new IP, its SSH key trusted automatically.
  3. The playbook: `.env` decrypted, runner registered (no token shown).
  4. A deploy, then the load balancer alternated between both VMs.
  5. Running the playbook again: `changed=0` on both.

Lessons learned:
- **A rebuilt server has a new SSH identity,** and SSH rightly refuses it ("Host key verification failed"). Don't blindly accept new keys. Read the key through a trusted channel (`multipass exec`) and add that. Terraform now does this on every create, and forgets the old key on destroy.
- **Terraform and Ansible do different jobs.** Terraform creates and deletes servers; Ansible sets up and fixes what's inside them. Many teams use both. Teams that always rebuild servers ("immutable servers") need Ansible less.

---

### Step 9: dub workers on their own VM

Dubs are slow and heavy (ffmpeg, Piper, waiting on Gemini); web requests are small and fast. Real setups keep them apart, so a busy dub never slows the website. Jobs already wait in MongoDB and are claimed atomically, so adding capacity means adding worker VMs. They don't need to talk to each other.

```
Browser → la-lb → api-server, api-server-2   (DUB_WORKER=off: web only)
                                   │ save jobs
                                   ▼
                    MongoDB on the laptop ◄── dub-worker-1 (not in the load balancer; claims jobs, 2 at a time)
```

Plan: **3 VMs** (about 77–80% of laptop RAM). A 4th worker only as a short test that adding one adds capacity. The real ceiling is Gemini's free tier, not the servers.

| Chunk | What | Status |
|---|---|---|
| 1 | `DUB_WORKER=off` switch for web-only servers; `DUB_TOTAL_SLOTS` for the wait estimate | ✅ done |
| 2 | Worker VM recipe: `deploy/ansible/dub-worker.yml` installs ffmpeg, Python and Piper | ✅ done |
| 3 | Terraform: `dub-worker-1` (15G disk), kept out of the load balancer's list | ✅ done |
| 4 | Wiring: per-role `.env`, worker deploys, storage bucket, Gemini key | ✅ done |
| 5 | Test: many dubs, crash the worker mid-dub, measure dubs/hour and RAM | ✅ done |

Chunk 1 test: a web-only backend (port 4000, `DUB_WORKER=off`) saved a dub; a second backend (port 4001, worker on) picked it up 1.4 s later and finished it. The web server never ran any dub work.

**Chunk 2: the worker's tools** (`deploy/ansible/dub-worker.yml`, for the `dub_workers` group)
- Installs ffmpeg and Python's venv tool, then Piper 1.9.1 in **`/opt/piper`**. Not in `~/app`: every deploy runs `rsync --delete` there and would wipe it.
- Ends by **speaking a test sentence** and checking the WAV file, so a broken install fails in Ansible, not in a user's dub.
- It's an Ansible playbook, not part of the cloud-init recipe: changing the recipe would rebuild both API VMs, and the playbook can be re-run to fix a worker.
- Tested on a throwaway VM (`multipass launch` + our SSH key): the first run took about 11 minutes (mostly ffmpeg's packages), and a second run changed nothing in 6 s. Piper takes 560 MB, and voices download on first use (~60 MB each, ~1.5 GB for all): the worker VM should get a 15G disk instead of 10G.
- Lesson: Multipass (a snap) can't read files in `/tmp`; pass cloud-init on stdin with `--cloud-init -`.
- For chunk 4: the worker's `.env` needs `PIPER_PYTHON=/opt/piper/venv/bin/python` and `PIPER_VOICES_DIR=/opt/piper/voices`, and the deploy must also ship `backend/scripts/dub_tts.py` (today it only ships `build/`).

**Chunk 3: the worker VM in Terraform** (`deploy/terraform/vm`)
- New variable `dub_workers` (name → runner label), default `dub-worker-1 = worker-1`, with its own disk size `dub_worker_disk = 15G`. Add a line to add a worker.
- Workers use the same cloud-init recipe as the API servers, so the existing VMs' setup didn't change and they weren't rebuilt (the plan only added the worker; the "2 to destroy" were the two generated files, rewritten).
- The load balancer's list (`rendered/lb/upstreams.conf`) still has only the API servers.
- Ansible's inventory now has two groups: `api_servers` and `dub_workers`. `bootstrap.yml` (secrets + runner) covers both; `dub-worker.yml` only workers. The `vms` output shows each VM's `role` and its bootstrap command.
- Built and tested: `terraform apply` created `dub-worker-1` (10.97.0.149 at the time) in about 5 minutes; `ansible-playbook dub-worker.yml` then installed the tools and Piper spoke its test sentence. Disk after: 4.1 GB used of 14 GB; the idle VM uses ~0.4 GB of its 2 GB. Not done yet (chunk 4): its `.env`, its deploy runner, and the app itself.
- Start and stop it like the others: `multipass start dub-worker-1` / `multipass stop dub-worker-1`.

**Chunk 4: wiring**
- **Storage stays LocalStack** on the VMs (it plays S3 there). The dub code works with any S3-style storage, so SeaweedFS is only for laptop dev mode. The vault was missing `STORAGE_BUCKET=fb-clone-uploads`: the backend has no bucket default in production, so any deploy since dub moved storage would have crashed on start. Added.
- **Each group gets its own lines in `.env`.** `bootstrap.yml` writes the shared `files/vm.env.vault`, then `app_env_extra` from `deploy/ansible/group_vars/<group>.yml`:
  - `api_servers`: `DUB_WORKER=off`, `DUB_TOTAL_SLOTS=2` (2 slots × 1 worker; raise it when you add workers)
  - `dub_workers`: `DUB_CONCURRENCY=2`, `PIPER_PYTHON`, `PIPER_VOICES_DIR`
- **The Gemini key is not in the vault.** This repo is public, and the vault only guards practice secrets. Workers get real outside keys from `deploy/ansible/files/dub-keys.env` (git-ignored, chmod 600), made from your dev settings:
  ```bash
  grep -E '^(GEMINI_API_KEY|GROQ_API_KEY)=' backend/.env > deploy/ansible/files/dub-keys.env
  chmod 600 deploy/ansible/files/dub-keys.env
  ```
- **Deploys reach the worker:** the workflow's matrix is now `vm-1, vm-2, worker-1`, and the release also ships `backend/scripts/dub_tts.py` (the worker runs it with Piper). `bootstrap.yml` registered the worker's runner (label `worker-1`).
- **Tested end to end** (3 VMs + stack ≈ 69% laptop RAM): sign-up and the dub request went through the load balancer to a web VM; the upload went straight to LocalStack; the worker VM picked the dub up 2.1 s later and finished a 9 s video in 34 s (27 s of it was downloading the French voice on first use). Status checks alternated between both web VMs, the dubbed video downloaded and played, and neither web VM ran any dub work. The worker got this first deploy by hand (same steps as the workflow), because the workflow change wasn't pushed yet.

**Chunk 5: load test** (1 worker, 2 dubs at a time, French; the first GitHub deploy to `worker-1` went green)

| Test | Dubs | Result |
|---|---|---|
| 9 s video, 6 users × 2, all sent at once | 12/12 done in 203 s | **~212 dubs/hour**; runs 6–10 s, one 166 s (waiting on Gemini); queue wait avg 36 s |
| 41 s video, 3 users × 2, all sent at once | 6/6 done in 74 s | **~294 dubs/hour, ~203 video-minutes/hour**; runs 17–26 s; queue wait avg 25 s |
| Kill the worker's app (`kill -9`) mid-dub | 1 | pm2 restarted it; after the 90 s heartbeat window the job was refunded, queued again and retried: **done after 116 s, charged once** |

What the numbers say:
- **The ceiling is Gemini's free tier, not our servers.** It allows 15 requests a minute per model (plus a daily cap), and each dub makes 2 (transcribe + translate). The worker log showed `429 ... limit: 15` and "retry in 59s". In theory that's at most ~7 dubs a minute.
- **One worker was nowhere near full:** load at most 1.4 on 2 CPUs, RAM at most 1.4 GB of 2 GB (with 2 dubs of 41 s at once). Laptop RAM peaked at 74% with everything running.
- **So a second worker wouldn't help yet**: it would only wait on Gemini too. It starts to pay off with a higher Gemini limit or with long videos, where Piper and ffmpeg take most of the time. Adding one is a line in `dub_workers` + raising `DUB_TOTAL_SLOTS` on the web servers.
- **Crash recovery costs ~90 s** of waiting (the stale-heartbeat window) before the retry starts.
- Small leftover: a crash leaves that dub's temp folder (`/tmp/dub-*`, a few MB) until the VM reboots. No processes were left behind.

## Starting and stopping

**Start everything** (in about this order):
```bash
export DOCKER_API_VERSION=1.44   # this machine's Docker Compose (v2.3.3) is older than Docker 29 accepts
multipass start api-server api-server-2 dub-worker-1   # check the IPs with: multipass list
docker compose -f docker-compose.local-aws.yaml up -d --no-deps localstack mongo redis
terraform -chdir=deploy/terraform/local apply   # recreate the bucket (LocalStack forgets on restart)
terraform -chdir=deploy/terraform/vm output vms # current IPs (they can change)
docker compose -f docker-compose.local-aws.yaml up -d --no-deps lb   # the load balancer
curl -I http://127.0.0.1:8080/                  # the app (each VM starts it by itself)
# the deploy runner also starts itself; GitHub shows it as "Idle" under Settings → Actions → Runners
```

**Stop everything** (frees about 2–3 GB of RAM):
```bash
multipass stop api-server api-server-2 dub-worker-1   # or delete them for good: terraform destroy in deploy/terraform/vm
docker stop la-lb la-localstack la-mongo la-redis la-api
sudo snap stop multipass   # optional: Multipass's own service uses ~335 MB
```

**Useful commands:**
```bash
ssh -i ~/.ssh/fb-practice ubuntu@10.97.0.67    # log in to the "EC2" (vm-1)
pm2 status ; pm2 logs api                      # on the VM: app status and logs
sudo ufw status verbose                        # on the VM: firewall rules
sudo tail -f /var/log/nginx/facebook-clone.access.log
gh run list --workflow deploy-local.yml        # recent deploys
gh run watch                                   # follow a deploy live
cd ~/actions-runner && sudo ./svc.sh status    # on the VM: runner service status
terraform -chdir=deploy/terraform/vm output vms # each VM's IP, ssh and bootstrap commands
curl -sI http://127.0.0.1:8080/ | grep X-Served-By   # which VM answered through the load balancer
cd deploy/ansible && ansible api_servers -m ping     # Ansible can reach every VM
docker exec la-localstack awslocal s3 ls s3://fb-clone-uploads --recursive
```

## RAM budget (15.6 GB machine, kept under 90%)

| Part | Typical RAM |
|---|---|
| Each VM (capped at 2 GB) | ~0.5 GB used inside; two VMs take the laptop from ~57% to ~70%; all three plus the stack ~69% from a 46% start |
| LocalStack | ~0.4 GB (cap 1 GB) |
| Mongo + Redis | ~0.12 GB |
| Docker image build | peaks ~2.5 GB (capped at 3 GB) |
| Terraform | ~0.2 GB while running |
| Load balancer (`la-lb`) | ~9 MB (cap 64 MB) |
| Ansible (on the laptop, only while running) | ~100 MB |
| Deploy runner (inside the VM) | ~50 MB idle; build and tests run on GitHub, not here |

Heavy commands run under `~/.local/bin/memcap` or with Docker memory caps.

## Known follow-ups

- Upgrade `@typegoose/typegoose` to 12 (supports mongoose 8), then drop `--legacy-peer-deps`.
- Make `utils/redis.ts` read `REDIS_HOST`/`REDIS_PORT` like the queues, so there's one way to configure Redis.
- Return the real S3 location from `uploadStreamToS3` instead of a hardcoded `amazonaws.com` URL.
- The repo's `docker-compose.yaml` `api` service still mounts the source into `/app` (a dev setup) and points at a missing `./frontend` folder.
- Bind the optional `api` service in `docker-compose.local-aws.yaml` to `127.0.0.1:4000`. It's still `"4000:4000"`, which is open on Wi-Fi whenever that container runs.
- Rotate the LocalStack token, which was shared in a chat.
- `backend/public/` isn't in git (locally it's an empty `static/` folder), so CI doesn't ship it and `rsync --delete` removed it from the VM. Nothing uses it today. The Dockerfile's `COPY public ./public` will fail when building from a fresh clone: add a tracked `.gitkeep` or drop that line.
- GitHub warns that `actions/checkout@v4` and `actions/setup-node@v4` run on deprecated Node 20. Move to newer major versions.
- Socket.io across VMs: add `@socket.io/redis-adapter` so events reach users on every VM, not just the one that sent them.
- `deploy/vm.env` (plaintext, git-ignored) is now only a leftover copy: the vault is the source of truth. Delete it once you've backed up `.vault-pass`.
- The cloud-init recipe's comments still say `README.md` (now `devops.md`). Fix it with the next real recipe change: any edit to that file rebuilds both VMs.
- Rolling updates with Ansible (`serial: 1`): update one VM at a time while the load balancer serves from the other.
- Dub worker: delete stale `/tmp/dub-*` folders (older than the 15 min time limit) when the worker starts, so a crash doesn't leave them until reboot.
- `terraform destroy` leaves the old runner listed as offline on GitHub (re-registering with `--replace` reuses the name). Remove it in the destroy step.
