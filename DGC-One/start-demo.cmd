@echo off
rem DGC One - local test version (fictional demo data only). Needs Node.js 20 or newer from nodejs.org.
cd /d "%~dp0"
set WRANGLER_SEND_METRICS=false
echo Installing packages (first run only takes a few minutes)...
call npm install --no-audit --no-fund || goto :err
if not exist apps\api\.dev.vars node -e "const c=require('crypto');require('fs').writeFileSync('apps/api/.dev.vars','ENCRYPTION_KEY='+c.randomBytes(32).toString('base64')+'\n')"
echo Updating the local database...
call npm --workspace @dgc/api run db:migrate:local || goto :err
if not exist apps\api\.wrangler\demo-ready (
  echo Loading fictional demo data...
  call npm run db:seed:local || goto :err
  if not exist apps\api\.wrangler mkdir apps\api\.wrangler
  type nul > apps\api\.wrangler\demo-ready
  type nul > apps\api\.wrangler\demo-messages-ready
)
if not exist apps\api\.wrangler\demo-messages-ready (
  call npm --workspace @dgc/api run db:seed:messages:local || goto :err
  type nul > apps\api\.wrangler\demo-messages-ready
)
if not exist apps\web\dist\index.html call npm --workspace @dgc/web run build
echo.
echo DGC One is starting at http://localhost:8787
echo Sign in with super@demo.dgc.local / DemoPass!2026  (close this window to stop)
start "" cmd /c "timeout /t 8 >nul & start http://localhost:8787"
cd apps\api
call npx wrangler dev --port 8787
goto :eof
:err
echo.
echo Something went wrong. Make sure Node.js 20+ is installed (https://nodejs.org) and try again.
pause
