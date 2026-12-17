#!/usr/bin/env bash
# Deploys the VaaniDesk backend to Cloud Run. This creates billed Google Cloud resources.
#
# VaaniDesk was decommissioned on 2026-12-17. The script is kept for reference and refuses to run
# unless the project, the site and the cost are all given on purpose:
#
#   PROJECT=my-project FRONTEND_ORIGIN=https://my-site.example ALLOW_BILLED_DEPLOY=yes \
#     ./scripts/deploy-backend.sh
#
# Creates (once) and reuses: a service account with Vertex AI access, a Cloud Storage bucket
# mounted at /data for the demo store (store.json), the DEMO_PASSCODE secret, and a budget alert.
# The service is public (browsers call it) but every demo route and live voice need the passcode;
# wrong passcodes are limited per caller. Cost limits: one instance at most, scales to zero when
# idle, one live session at a time, each at most LIVE_VOICE_MAX_SESSION_SECONDS, and at most
# SESSIONS_PER_HOUR / SESSIONS_PER_DAY billed Gemini sessions (saved in the bucket, so a restart
# does not reset them). A budget alert only emails: it does not stop spending (see README).
#
# Required (environment variables; there are no defaults, so nothing is deployed by accident):
#   PROJECT              Google Cloud project with billing enabled
#   FRONTEND_ORIGIN      the site allowed to call the backend
#   ALLOW_BILLED_DEPLOY  yes: you accept that this creates billed resources
#
# Optional:
#   REGION           Cloud Run + bucket region  (default: us-central1)
#   SERVICE          Cloud Run service name     (default: vaanidesk-api)
#   DEMO_PASSCODE    set or replace the passcode (default: keep the saved one, or generate one)
#   DEMO_OPEN_ACCESS true: no passcode needed at all (Origin check and session caps still apply)
#   LIVE_VOICE_MODE  gemini (billed, the default) or offline (free typed stand-in, for testing)
#   SESSIONS_PER_HOUR / SESSIONS_PER_DAY  caps on billed Gemini sessions (default: 10 / 30)
#   BUDGET_AMOUNT    budget alert amount, in the billing account's currency (default: 1000INR)
#   SKIP_BUDGET=1    do not create the budget alert
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "${ALLOW_BILLED_DEPLOY:-}" != "yes" ] || [ -z "${PROJECT:-}" ] || [ -z "${FRONTEND_ORIGIN:-}" ]; then
  echo "VaaniDesk was decommissioned on 2026-12-17. Nothing was deployed." >&2
  echo "To deploy it again (billed), set PROJECT, FRONTEND_ORIGIN and ALLOW_BILLED_DEPLOY=yes." >&2
  exit 1
fi

REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-vaanidesk-api}"
BUDGET_AMOUNT="${BUDGET_AMOUNT:-1000INR}"
LIVE_VOICE_MODE="${LIVE_VOICE_MODE:-gemini}"
SESSIONS_PER_HOUR="${SESSIONS_PER_HOUR:-10}"
SESSIONS_PER_DAY="${SESSIONS_PER_DAY:-30}"
DEMO_OPEN_ACCESS="${DEMO_OPEN_ACCESS:-false}"
BUCKET="${PROJECT}-vaanidesk-demo-data"
SA_EMAIL="vaanidesk-backend@${PROJECT}.iam.gserviceaccount.com"
SECRET="vaanidesk-demo-passcode"
CONTAINER_UID=10001 # the non-root user in backend/Dockerfile

step() { printf '\n==> %s\n' "$*"; }

step "Project $PROJECT, region $REGION, service $SERVICE"

step "Enabling APIs (Cloud Run, Cloud Build, Artifact Registry, Secret Manager, Storage, Vertex AI)"
gcloud services enable --project "$PROJECT" \
  run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com storage.googleapis.com aiplatform.googleapis.com

step "Service account $SA_EMAIL (Vertex AI user)"
if ! gcloud iam service-accounts describe "$SA_EMAIL" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud iam service-accounts create vaanidesk-backend --project "$PROJECT" \
    --display-name "VaaniDesk backend (Cloud Run)"
fi
# Only write the project IAM policy when the role is missing (a read is cheap; a write rewrites the
# whole project policy and can stall).
if ! gcloud projects get-iam-policy "$PROJECT" --flatten "bindings[].members" \
  --filter "bindings.members:serviceAccount:$SA_EMAIL AND bindings.role:roles/aiplatform.user" \
  --format "value(bindings.role)" | grep -qx roles/aiplatform.user; then
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA_EMAIL" \
    --role roles/aiplatform.user --condition None --quiet >/dev/null
fi

step "Demo data bucket gs://$BUCKET (private)"
if ! gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --project "$PROJECT" --location "$REGION" \
    --uniform-bucket-level-access --public-access-prevention
fi
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$SA_EMAIL" \
  --role roles/storage.objectUser >/dev/null

step "Demo passcode (Secret Manager: $SECRET)"
if ! gcloud secrets describe "$SECRET" --project "$PROJECT" >/dev/null 2>&1; then
  # About 79 random bits, without look-alike characters (0/o, 1/l/i). Never printed.
  passcode="${DEMO_PASSCODE:-$(python3 -c 'import secrets
a = "abcdefghjkmnpqrstuvwxyz23456789"
print("vaani-" + "-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(4)))')}"
  printf '%s' "$passcode" | gcloud secrets create "$SECRET" --project "$PROJECT" \
    --replication-policy automatic --data-file -
elif [ -n "${DEMO_PASSCODE:-}" ]; then
  printf '%s' "$DEMO_PASSCODE" | gcloud secrets versions add "$SECRET" --project "$PROJECT" --data-file -
fi
gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT" \
  --member "serviceAccount:$SA_EMAIL" --role roles/secretmanager.secretAccessor >/dev/null

env_file="$(mktemp)"
trap 'rm -f "$env_file"' EXIT
cat >"$env_file" <<EOF
ENVIRONMENT: "production"
GOOGLE_CLOUD_PROJECT: "$PROJECT"
GOOGLE_CLOUD_REGION: "$REGION"
CORS_ALLOWED_ORIGINS: "$FRONTEND_ORIGIN"
LIVE_VOICE_ENABLED: "true"
LIVE_VOICE_MODE: "$LIVE_VOICE_MODE"
LIVE_VOICE_MAX_SESSION_SECONDS: "180"
LIVE_VOICE_MAX_SESSIONS_PER_HOUR: "$SESSIONS_PER_HOUR"
LIVE_VOICE_MAX_SESSIONS_PER_DAY: "$SESSIONS_PER_DAY"
DEMO_STORE_PATH: "/data/store.json"
DEMO_OPEN_ACCESS: "$DEMO_OPEN_ACCESS"
EOF

# Volumes are part of the service: set them on the first deploy, later deploys keep them.
volume_flags=()
if ! gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" >/dev/null 2>&1; then
  volume_flags=(
    --add-volume "name=demo-data,type=cloud-storage,bucket=$BUCKET,mount-options=uid=$CONTAINER_UID;gid=$CONTAINER_UID"
    --add-volume-mount "volume=demo-data,mount-path=/data"
  )
fi

step "Building and deploying (Cloud Build builds backend/Dockerfile; takes a few minutes)"
gcloud run deploy "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --source "$ROOT/backend" \
  --service-account "$SA_EMAIL" \
  --allow-unauthenticated \
  --execution-environment gen2 \
  --min-instances 0 --max-instances 1 \
  --concurrency 20 --cpu 1 --memory 512Mi --cpu-boost \
  --timeout 300 \
  --env-vars-file "$env_file" \
  --set-secrets "DEMO_PASSCODE=$SECRET:latest" \
  ${volume_flags[@]+"${volume_flags[@]}"} \
  --quiet

URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)')"

step "Checking $URL/health"
curl -fsS --retry 5 --retry-delay 3 --retry-all-errors "$URL/health"
echo

step "Keeping only the 3 newest backend images (Artifact Registry storage is billed)"
policy_file="$(mktemp)"
trap 'rm -f "$env_file" "$policy_file"' EXIT
cat >"$policy_file" <<'POLICY'
[
  {"name": "keep-newest-3", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 3}},
  {"name": "delete-older", "action": {"type": "Delete"}, "condition": {"olderThan": "1d"}}
]
POLICY
gcloud artifacts repositories set-cleanup-policies cloud-run-source-deploy \
  --project "$PROJECT" --location "$REGION" --policy "$policy_file" --no-dry-run --quiet >/dev/null ||
  echo "Could not set the image cleanup policy (optional)." >&2

if [ "${SKIP_BUDGET:-}" != "1" ]; then
  step "Budget alert ($BUDGET_AMOUNT for project $PROJECT; emails billing admins at 50/75/90/100%)"
  billing="$(gcloud billing projects describe "$PROJECT" --format 'value(billingAccountName)' | sed 's|billingAccounts/||')"
  gcloud services enable billingbudgets.googleapis.com --project "$PROJECT"
  # --quiet and </dev/null: these commands otherwise wait on a hidden prompt when not run in a
  # terminal.
  if [ -n "$(gcloud billing budgets list --quiet --billing-account "$billing" \
    --billing-project "$PROJECT" --filter "displayName='VaaniDesk demo'" \
    --format 'value(name)' </dev/null 2>/dev/null)" ]; then
    echo "Budget 'VaaniDesk demo' already exists."
  elif ! gcloud billing budgets create --quiet --billing-account "$billing" --billing-project "$PROJECT" \
    --display-name "VaaniDesk demo" --budget-amount "$BUDGET_AMOUNT" \
    --filter-projects "projects/$PROJECT" \
    --threshold-rule percent=0.5 --threshold-rule percent=0.75 \
    --threshold-rule percent=0.9 --threshold-rule percent=1.0 </dev/null; then
    echo "Could not create the budget alert. Create it in the console: Billing > Budgets & alerts." >&2
  fi
fi

step "Done"
echo "Backend URL: $URL"
echo "Passcode:    gcloud secrets versions access latest --secret $SECRET --project $PROJECT"
echo
echo "Next: point the Vercel frontend at the backend and redeploy it:"
echo "  cd frontend && npx vercel env add NEXT_PUBLIC_API_BASE_URL production   # value: $URL"
echo "  npx vercel deploy --prod"
