#!/usr/bin/env bash
# Gives a freshly built VM the two things cloud-init deliberately leaves out, because they're secrets:
#   1. the app's settings: deploy/vm.env (git-ignored) -> ~/app/.env on the VM, chmod 600
#   2. the GitHub deploy runner, registered with a one-time token that's never printed
#
# Usage: deploy/scripts/bootstrap-vm.sh <vm-name> <runner-label>
#   e.g. deploy/scripts/bootstrap-vm.sh api-server-2 vm-2
#
# Safe to run again: it overwrites .env and re-registers the runner (--replace).
set -euo pipefail

VM="${1:?usage: bootstrap-vm.sh <vm-name> <runner-label>}"
LABEL="${2:?usage: bootstrap-vm.sh <vm-name> <runner-label>}"
REPO="NazmulHossainShovon/facebook-clone"
ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/vm.env"

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (the app's settings for the VMs)" >&2; exit 1; }

echo "Waiting for cloud-init to finish on $VM..."
multipass exec "$VM" -- cloud-init status --wait > /dev/null

echo "Copying the app's settings to $VM:~/app/.env"
multipass exec "$VM" -- bash -c 'umask 077 && cat > /home/ubuntu/app/.env' < "$ENV_FILE"

echo "Registering the deploy runner as '$VM' with labels local-vm,$LABEL"
# The token goes straight from GitHub into config.sh through a pipe: not printed, not saved.
gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token |
  multipass exec "$VM" -- bash -c "
    set -euo pipefail
    read -r TOKEN
    cd /home/ubuntu/actions-runner
    ./config.sh --url https://github.com/$REPO --token \"\$TOKEN\" \
      --name '$VM' --labels 'local-vm,$LABEL' --unattended --replace > /dev/null
    sudo ./svc.sh install ubuntu > /dev/null
    sudo ./svc.sh start > /dev/null
  "

echo "Done. GitHub should now list runner '$VM' as online:"
gh api "repos/$REPO/actions/runners" --jq ".runners[] | select(.name == \"$VM\") | \"  \(.name): \(.status), labels \([.labels[].name] | join(\",\"))\""
