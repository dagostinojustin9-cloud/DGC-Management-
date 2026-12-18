#!/usr/bin/env bash
# DGC One — local test version (fictional demo data only). Needs Node.js 20 or newer.
set -e
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false
echo "Installing packages (first run only takes a few minutes)..."
npm install --no-audit --no-fund
if [ ! -f apps/api/.dev.vars ]; then node -e "const c=require('crypto');require('fs').writeFileSync('apps/api/.dev.vars','ENCRYPTION_KEY='+c.randomBytes(32).toString('base64')+'\n')"; fi
echo "Updating the local database..."
npm --workspace @dgc/api run db:migrate:local
if [ ! -f apps/api/.wrangler/demo-ready ]; then
  echo "Loading fictional demo data..."
  npm run db:seed:local
  mkdir -p apps/api/.wrangler && touch apps/api/.wrangler/demo-ready apps/api/.wrangler/demo-messages-ready
elif [ ! -f apps/api/.wrangler/demo-messages-ready ]; then
  npm --workspace @dgc/api run db:seed:messages:local
  touch apps/api/.wrangler/demo-messages-ready
fi
[ -f apps/web/dist/index.html ] || npm --workspace @dgc/web run build
echo ""
echo "DGC One is starting at http://localhost:8787"
echo "Sign in with super@demo.dgc.local / DemoPass!2026  (press Ctrl+C to stop)"
( sleep 6; (open http://localhost:8787 || xdg-open http://localhost:8787) >/dev/null 2>&1 ) &
cd apps/api && npx wrangler dev --port 8787
