# RootShala AI

<div align="center"><img src="RootShala/public/banner.jpg" alt="RootShala banner" width="100%"></div>

RootShala is an educational ERP prototype with role-specific school administration dashboards, attendance, fee records, document workflows, timetable scheduling and optional AI-assisted interfaces.

**Current release scope:** local, synthetic-data demonstration only. Do not use this version with actual students, parents, school finances or identity documents. It is not a production-ready school management service. A previously hosted demo and its Firebase configuration have not been audited or changed by these source changes.

## Run the local demo

Requirements: Node.js 22, npm, Java (for the Firebase emulator), and permission to install development packages. All data in this workflow stays on loopback-only emulators. The Firebase CLI may fetch its official emulator artifact and public CLI configuration during initial setup; do not run it in an environment that disallows those network reads. Do not connect the emulators to a real Firebase project.

1. In the repository, change to the application directory: `cd RootShala`.
2. Install locked dependencies: `npm ci`.
3. Copy `.env.example` to `.env`; choose your own local-only `ROOTSHALA_DEMO_PASSWORD` of at least 10 characters (maximum 72 UTF-8 bytes). Do not reuse a real password.
4. Start the isolated emulators: `npm run emulators`.
5. In a second terminal inside RootShala, run `npm run seed:demo`. The script refuses non-loopback or non-demo configuration and refuses to overwrite an existing database.
6. Start the application: `npm run dev` and open http://127.0.0.1:5174.

Local accounts created by the seed use your chosen demo password: DEMO-ADMIN, DEMO-PRINCIPAL, DEMO-TEACHER, DEMO-FINANCE and DEMO-RECEPTION. DEMO-TEACHER is assigned only Class 1-A. They are not cloud credentials. The public browser `/init-db` path no longer initializes data.

## Authorization baseline

Database rules deny access unless the Firebase custom-token session exists, is less than one hour old, matches the current stored staff ID and role, and the account is not awaiting password reset. Users and sessions cannot be read or written directly, even by administrators. Account management goes through guarded server endpoints; user-list responses contain no passwords or password hashes.

| Role | Scope implemented |
|---|---|
| Super Admin | School-wide operational data, user management through the authenticated API; never direct credential/session access |
| Principal | School-wide students, attendance, teachers, fees (read only), timetable and document review; no account credential access |
| Class Teacher | Assigned homeroom student and attendance records only, no full collection read or financial/document-status changes; a missing class assignment grants no student data |
| Accountant | Fees and fee-receipt documents, fee-mismatch escalations, reduced student fee-status projection; not full student or admission records |
| Receptionist | Admission-form documents and reduced student directory projection; no fee ledger |
| Other staff | Timetable/grades where allowed; remaining role-specific capabilities require future policy and fixture work |
| Student / Parent / anonymous | No school-wide data access |

Restricted collections are read through a server-side scoped projection rather than pretending database rules filter an unrestricted list. Class Teacher attendance writes must refer to an existing student in the same homeroom. Login no longer exposes a public staff profile lookup. The bearer is held in tab memory, expires after one hour, and logout removes the server-side session. A password-reset account cannot use protected operations until reset and re-login.

Some prototype UI modules still display actions that the conservative policy denies. A denied action remains denied; do not relax the backend to make a UI button work. Client-written activity logs are not a trusted audit trail. The original broad demo rules cannot be treated as proof of production-grade RBAC.

## AI integrations and data handling

Gemini, OCR and TTS requests are disabled unless an administrator explicitly configures server-side keys and enables external AI. Do not upload real school data, documents, personal details or credentials. Provider outputs are suggestions and cannot automatically execute an action; the offline command handler explicitly reports that it performed no action. Google Workspace email and task synchronization are unavailable: inherited example inbox/contact fixtures were removed, no messages may be sent, and the task board is local only. Other modules remain prototype interfaces, not proof of a working integration, guaranteed timetable solution or message delivery.

Cloud deployment is out of scope for this release. If an authorized operator later configures a separate Firebase project, set explicit server service account/database URL and matching Vite public Firebase configuration as shown in the example. Do not store secrets in Vite variables or source. Never point the local seed at a cloud project. Existing cloud users, publicly known demo passwords, tokens, rules and provider credentials must be reviewed separately; revoke any exposed credentials and validate access rules on a disposable instance before deployment.

## Verification

From `RootShala/`:

- `npm run lint` — TypeScript type check.
- `npm run build` — Vite application and Express server build.
- `npm run test:offline` — local HTTP tests with all backend/provider settings removed. Checks health, anonymous staff enumeration, and that every protected API rejects unauthorized calls before a database or provider is contacted.
- `npm run test:security` — optional Auth/Realtime Database emulator regression suite with synthetic records: credential/session isolation, homeroom restrictions, attendance consistency, fee/document boundaries, log edits, and session revocation. Requires explicit permission for emulator setup/download. **Emulator results have not been verified in this release environment.** The local run stopped at CLI setup because network access to Firebase's public configuration endpoint was not permitted.

Continuous integration runs type checking, offline API tests and the production build only. Older tests against the public demo, hardcoded credentials, and obsolete synthetic fixtures with realistic-looking contact details have been retired. Nothing in CI deploys Firebase rules, changes real data or enables a paid model call.

## Technology

React / TypeScript, Vite, Express, Firebase Realtime Database and Firebase Auth, with optional server-side AI integrations.
