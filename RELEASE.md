# GILNET release preparation

## Windows

Run `npm run package:windows` to create a Windows x64 NSIS installer in `release/windows`. The installer packages the local Electron app and its bundled TanStack server; it does not simply open the hosted site. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or `VITE_SUPABASE_ANON_KEY`) to the intended backend before packaging. The bundled key must be public/publishable; never bundle a service-role key. Configure trusted server-side access after installation through File > Configure Supabase server key, where Electron encrypts the key with Windows `safeStorage`. Desktop update checks read the current version and trusted release URLs from the Vercel deployment manifest; Electron downloads the matching `latest.yml`, installer, and blockmap from the GitHub Release. The Vercel downloads page at `https://gilnet-gpm-connect.vercel.app/download/` provides the Windows installer and signed Android APK through the versioned GitHub Release assets. This avoids trying to host large binaries in a Vercel deployment. Existing 2.6.6 installs still use the old Supabase updater feed, so install 2.6.7 once from the Vercel downloads page; subsequent Windows updates use the Vercel manifest and GitHub release feed. The legacy portable wrapper remains available with `npm run package:windows:portable`.

Before distribution, test the installer on a clean Windows device, verify first launch, offline relaunch, local writes and reconnect synchronization, and sign the installer with an Authenticode certificate. Existing 2.6.6 installs need one manual install of the 2.6.7 GitHub-release installer; subsequent desktop updates can be installed from Settings.

## Android

The Capacitor app loads its local client bundle from `dist/client`; `npm run android:sync` builds both bundles, renders a bootstrap HTML shell with the local server bundle, and syncs the result to Android. Use `npm run android:build:debug` for a test APK. Supabase login and cloud sync require internet access. Server-side staff administration also requires an accessible server-function endpoint; Capacitor does not configure a remote server URL. Play Store distribution requires a signed release build and the same protected keystore for subsequent updates.

Android builds require Java 21 or newer, the Android SDK and a signing keystore. The launcher icon and native splash screens are generated from `public/icon-1024.png` with `npm run android:branding`; run this after changing the source icon. Use `npm run android:build:debug` for a local test APK. For a distributable update, create the release key once with `.\scripts\create-android-keystore.ps1`, then build with `.\scripts\build-android-release.ps1`. The key stays under `%USERPROFILE%\.gilnet\android`; its randomly generated password is DPAPI-encrypted for the current Windows account. Back up the `.p12` file and maintain access to the Windows account that protects its password. Never replace or commit the release key; future APK updates must use the same key. The release build reads the app version from `package.json` unless `GILNET_ANDROID_VERSION` is set for an Android-only version override. An override produces a versioned APK filename and must increase the Android version code.

Vercel builds publish a versioned Android web bundle alongside the app deployment. Android checks the Vercel deployment manifest and can install JavaScript, HTML, and CSS changes from Account without downloading a new APK. These live bundles do not change native permissions or plugin code; those changes still require a signed APK. The app preserves its Capacitor storage origin, verifies bundle downloads through the updater plugin, and will not activate a bundle while local changes are waiting to sync.

Apply `drizzle/migrations/0003_property_assets_storage.sql` only to a Supabase project confirmed to be missing the `property_assets` bucket. In the current setup, that is the new Electron backend; leave the old Android/site backend untouched if its uploads still work. Keep the projects separate and do not copy user or property data between them.

The Supabase Auth email OTP length is set to six digits to match the app's confirmation and password-reset forms. This project-wide setting applies to all email OTP messages.

The new Electron backend also needs the `staff_members` and private-message database objects from migration `0002`. Verify those objects before applying that migration, since the backend may already have some of its changes; Messages can fall back to property-scoped profiles and roles for directory display while `staff_members` is absent. Apply migration `0005_staff_role_constraints.sql` to each Supabase backend after verifying its `user_roles` and `staff_members` tables; it enables every role offered by Staff Management and the department values used when adding staff. Apply `0006_supabase_installer_updates.sql` to create the public `installers` bucket and extend the existing `app_versions` table; do not create a second `app_versions` table.

After approving a code release, prepare its version and release notes with:

```powershell
npm run release:prepare -- patch "Short release notes"
```

Use `minor` or `major` instead of `patch` when appropriate. Deploy the web app after the version bump so its deployment manifest publishes the same version as the installers. Run the **Build native installers** workflow with the Windows and Android options enabled; it builds both files and places the versioned installer, `.blockmap`, `latest.yml`, and signed APK in one GitHub Release. The Vercel downloads page links to those release assets, and the desktop updater uses the release's `latest.yml`. Do not advertise a new version until the Vercel manifest and release assets match.

The `app_versions` table remains a legacy fallback for clients that cannot use the Vercel manifest. Do not rely on it for the desktop updater or the Vercel downloads page.

## PWA, offline app and updates

The published PWA uses `public/manifest.webmanifest` and `public/sw.js`. Offline registration is disabled in the editor and preview. Open the home page and each operational page online first, then disconnect and reopen from the installed icon. Confirm existing property data appears, a saved operational change survives closing, and it syncs when reconnected.

Updates are announced by the Account badge and applied only after a user checks and confirms; “Not now” leaves the current web session and saved data alone. `forced` remains false. A failed check is not reported as “Up to date”. Updates never delete local storage or all caches, and there is no automatic navigation on worker activation. Test a newer published release with an older installed version before claiming update delivery verified.
