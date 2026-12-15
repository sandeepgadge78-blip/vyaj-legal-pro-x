# VYAJ LEGAL PRO X

Offline-first case and decree recovery workspace for civil-court matters. The app includes paise-based interest calculations, PDF/OCR import, encrypted document storage, hearing-calendar export, task deadlines, legal reports, and optional Firebase sync.

## Development

Requirements: Node.js 22+, npm, Rust stable, and the `wasm32-unknown-unknown` target.

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run build:wasm
npm run dev
```

Run all repository checks with `npm run verify`. Pull requests and pushes to `main` run the same checks in GitHub Actions.

## Data protection and recovery

- Set an 8–12 digit app PIN before adding or opening documents. The document vault key is wrapped with PBKDF2-SHA256 (600,000 iterations) and AES-GCM; case workspace snapshots are encrypted locally after PIN setup.
- Save the one-time recovery key outside this device. It can recover the vault and set a new PIN; a newly generated recovery key invalidates the previous one.
- Older installations with a plaintext vault key migrate it when the existing PIN is used. The app displays the recovery key before unlocking.
- Local case data and document files remain device-local unless explicitly exported or synced. New downloaded and Google Drive backups encrypt the workspace and include a recovery-key-wrapped vault key; older plain JSON backups are not encrypted. Firebase sync sends case records to the configured Firebase project and is protected by its Firestore rules.
- The app PIN is an access safeguard, not a substitute for operating-system security or protection against malicious same-origin scripts.

## Hearing reminders

The calendar can export `.ics` events with day-before reminders. The app does not send server-side email, SMS, or push notifications. Those require a configured notification service and user consent; no scheduled workflow is enabled until that service exists.

## Legal calculations

Financial values are stored in paise. Court-approved rates, dates, rate segments, legal assumptions, and extracted PDF fields must be checked against the actual court order and by qualified counsel. Reports are working records, not legal advice.
