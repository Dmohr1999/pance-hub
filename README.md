# 🩺 PANCE Hub

Dustin's PANCE study hub: a searchable, installable web app organized by the NCCPA PANCE content blueprint (2025), with daily AI-written practice questions.

**Open it:** https://dmohr1999.github.io/pance-hub/

This repository holds only the app's code. All content, notes and progress live in the private `pance-hub-data` repository and are loaded with a personal GitHub token entered in the app's Settings.

- `index.html`, `app.css`, `app.js`: the app
- `store.js`: saves to this device (IndexedDB) and syncs to the private data repo through the GitHub API
- `ai.js`: Claude API calls (daily questions, turning lecture slides into cards); the API key stays in the browser
- `blueprint.js`: the NCCPA PANCE blueprint categories, weights, and example conditions
- `vendor/anthropic.mjs`: the Anthropic TypeScript SDK bundled for the browser
