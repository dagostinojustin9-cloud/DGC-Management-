# Run the DGC One test version on your computer

This runs DGC One locally with **fictional demo data only**. Nothing is sent to company systems.

1. Install **Node.js 20 or newer** from https://nodejs.org (the "LTS" download), then restart the computer.
2. Start it:
   - **Windows:** double-click `start-demo.cmd` in this folder.
   - **Mac / Linux:** open Terminal in this folder and run `bash start-demo.sh`.
3. The first start takes a few minutes. Your browser then opens **http://localhost:8787**.
4. Sign in with `super@demo.dgc.local` and password `DemoPass!2026`.
   Other demo roles use the same password: `pm@`, `pm2@`, `foreman@`, `employee@`, `accounting@`, `exec@`, `admin@`, `sub@demo.dgc.local`.

To stop, close the window (or press Ctrl+C). To start again, repeat step 2; later starts take seconds
and keep what you entered. Updating to a newer version: unzip it into a new folder, or copy it over this
one; the start script updates the local database automatically.

Try: Messages (send a photo between two browsers signed in as different people), Projects → a project →
Drawings (upload a multi-page PDF; it stays together as one document), Drone Maps (upload a `.glb` model).
