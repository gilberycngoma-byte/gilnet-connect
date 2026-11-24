# Emergency Super Admin Recovery

## Important

The emergency account is an ordinary online Supabase Auth account with Super Admin access. “Offline” means its recovery instructions are stored securely offline; Supabase login and MFA still require internet access. Do not create a local PIN-only or offline bypass account.

Do not mark an emergency account ready until Supabase enforces the required TOTP MFA for Super Admin actions. The repository review did not verify or enable that project-level setting.

## Provisioning

1. Use a dedicated, organization-controlled email address that is not tied to one employee’s personal mailbox. Secure mailbox recovery separately.
2. Have an authorized project owner create the Supabase Auth user and assign the `super_admin` role through the approved Admin Hub access-management process. Do not edit Auth metadata directly from the client or share another administrator’s account.
3. Set a unique, high-entropy password and store it in the organization’s approved password manager. Do not put it in this repository, an app, a device note, or the sealed envelope.
4. Enroll a dedicated TOTP authenticator and verify that privileged actions require MFA. Store any provider-issued recovery codes in a sealed, tamper-evident envelope in the lodge safe. If the configured Supabase MFA flow does not issue recovery codes, do not invent substitute codes; arrange recovery through the Supabase project owner and record that limitation.
5. Keep the account unused for routine work. Record the custodian, provisioning date, last test date, and envelope seal identifier without recording passwords, TOTP seeds, or recovery codes.
6. Require two authorized custodians to witness access to the sealed material. Keep the password manager and recovery-code envelope under separate controls where practical.
7. Test access quarterly using a planned, non-disruptive exercise. Confirm MFA and recovery procedures, then sign out and reseal or rotate credentials if any secret was exposed.

## Lockout recovery

1. Record the incident, obtain approval from two authorized custodians, and confirm the primary administrator is actually unavailable or locked out.
2. Retrieve the emergency account email from the sealed record and password from the approved password manager. Sign in through the normal Supabase Auth flow and complete TOTP. Use a recovery code only if Supabase issued it.
3. Restore the primary administrator through the approved Supabase Auth/Admin Hub recovery process. Verify the intended account and role before changing access. Do not share credentials or disable MFA as a shortcut.
4. Revoke the primary account’s active sessions when compromise is suspected, issue a password reset, and require the primary administrator to re-enroll MFA if its factor may be exposed.
5. Verify the primary account can sign in and perform its authorized duties. Sign out the emergency account immediately.
6. After use, rotate its password and MFA recovery material if accessed or exposed, update the password manager, replace and reseal printed material, and record the completion date.
7. Review available Supabase Auth and project logs for suspicious activity. The application-wide append-only audit log was not present at the time of the repository review; do not assume it exists until deployed and tested.

If neither the primary nor emergency account can authenticate, use Supabase’s official project-owner recovery/support process. Do not create an untracked Super Admin or bypass database access controls.
