# GILNET GPM CONNECT Security Review

**Review date:** 2026-11-21  
**Scope:** Read-only static review of repository code, Supabase migrations/functions, and deployment configuration. No live Supabase project, Netlify account, or GitHub secrets were accessed. No production build or deployment was performed.

## Summary

The review found no confirmed cross-property authorization bypass or committed service-role credential in the inspected files. This is not a certification of the deployed system: live RLS policies, Auth settings, function secrets, Storage policies, database backups, and two-property isolation were not verified.

| Flag | Result | Summary |
|---|---|---|
| 1. Database RLS | Partial / unverified | Reviewed core migrations contain property-scoped policies, but deployed policy state and the requested two-user cross-property test were not checked. |
| 2. Keys | Fail | No committed credential was identified. The deployment workflow invokes mutable `netlify-cli@latest` while its deployment token is available. |
| 3. Login | Fail | Existing login lockout is present, but Super Admin TOTP enforcement and a 30-minute inactivity timeout were not found. |
| 4. Validation and headers | Fail | No confirmed user-controlled XSS path was found in the reviewed rendering, but site-wide response security headers are absent. |
| 5. Edge Functions | Fail | Reviewed handlers include manual authentication/property checks; general per-function rate limits are absent and wildcard CORS is configured. |
| 6. Monitoring and audit | Fail | No general audit-event trail, configured Sentry monitoring, or application health endpoint was found. |
| 7. Backup and recovery | Fail | Existing scheduled backups are partial; PITR and full-project restore capability were not verified. |

## Findings

| # | Severity | Evidence | Finding | Confidence |
|---|---|---|---|---|
| 1 | Low | `drizzle/migrations/0000_gpm_shared_property_operations.sql:21-23`; `supabase/migrations/20261116010000_admin_hub_access_roles.sql:83-84` | Static review indicates property-scoped policies for reviewed operational data. The live policy state, complete requested table list, and cross-property query test remain unverified. | 9/10 |
| 2 | Medium | `.github/workflows/deploy.yml:59-62` | `netlify-cli@latest` is mutable and runs in a step with `NETLIFY_AUTH_TOKEN`. Pin a reviewed version and verify integrity before exposing deployment credentials to it. No committed key value was identified during the review. | 9/10 |
| 3 | High | `supabase/config.toml:24-26`; `src/integrations/supabase/client.ts:77-80`; `supabase/migrations/20261116080000_login_lockout.sql:1-4` | Super Admin TOTP enforcement and 30-minute inactivity logout were not found. Existing login lockout is account-based and triggers after three failed attempts within 15 minutes; the requested per-IP/email five-attempt policy was not established. | 8/10 |
| 4 | Medium | `netlify.toml:1-3` | Netlify configuration has no site-wide CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, Referrer-Policy, or Permissions-Policy headers. Existing external resources and update flows should be inventoried before enforcing a restrictive CSP. | 10/10 |
| 5 | High | `supabase/config.toml:1-22`; `supabase/functions/gpm-mobile-api/index.ts:310-327`; `supabase/functions/gpm-property-backup-worker/index.ts:194-204` | Reviewed endpoints perform manual authentication/property checks or a worker-secret check, but wildcard CORS and absence of general Edge Function rate limiting leave cross-origin and abuse controls broader than requested. | 8/10 |
| 6 | Medium | `src/lib/error-capture.ts`; no health route or general audit trigger found in the reviewed tree | No configured Sentry service, general append-only activity log for money/deletion actions, or `/health` readiness endpoint was found. Backup-run status records are not a substitute for application-wide audit logging. | 9/10 |
| 7 | Medium | `supabase/migrations/20261116060000_property_backups_storage.sql:1-20`; `supabase/functions/gpm-property-backup-worker/index.ts:55-61,109-116`; `src/components/gpm/SupabaseBackupPanel.tsx:190-207` | Existing property backup flow is scoped and useful for recovery, but excludes private messages and unsynced device data and is not a full database/Auth/schema restore. Supabase PITR availability and restore procedures were not verified. | 9/10 |

## Required external verification

These items require authorized access to the relevant Supabase, GitHub, or Netlify project and were not changed during this review:

- Confirm deployed migrations, RLS status, policies, grants, and anonymous access for every production table.
- Run cross-property SELECT/INSERT/UPDATE/DELETE tests using two authorized test accounts.
- Review Supabase Auth MFA, email confirmation, leaked-password protection, and session settings.
- Review Edge Function secrets, deployed code/configuration, Storage bucket policies, and production CORS behavior.
- Confirm Supabase plan/PITR configuration, backup retention, and a tested restore point.
- Verify GitHub repository secrets and Netlify deployment settings without printing or exposing secret values.

## Operational constraints

Do not claim these controls are enabled until the corresponding live settings and tests have been verified. Tightening RLS, CORS, CSP, or session policies can affect offline-first behavior and existing integrations; validate on a staging project before production rollout.
