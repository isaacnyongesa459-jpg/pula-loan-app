# Zaka native app (Capacitor)

Zaka ships today as an installable PWA (`manifest.webmanifest`, standalone
display, `beforeinstallprompt` install button in the app). This document
describes wrapping the same frontend in a native Android/iOS shell with
[Capacitor](https://capacitorjs.com/) when a store build is wanted. Nothing
here is built or published yet — `capacitor.config.json` in the repo root is
the starting configuration.

## Honest limitations first

- **Screenshot blocking is native-only.** The web/PWA build cannot block
  screenshots or screen recording, and the app says so on sensitive screens
  (wallet, withdraw, deposit, payment submission, loan status,
  transactions, profile). Only a native build can enforce it:
  - Android: `FLAG_SECURE` (below) blocks screenshots, screen recording and
    the recents thumbnail.
  - iOS has no equivalent API. The usual mitigation is blurring/hiding
    content when the app resigns active, plus detecting
    `UIScreen.capturedDidChangeNotification` and warning the user. Do not
    claim iOS screenshots are blocked.
- A native shell does not change the money rules: deposits stay
  **Pending Verification**, withdrawals stay **Pending Processing**, the
  loan fee is shown but **not collected**, the demo destination
  `0000000000` stays labelled simulated/test, and licensing status stays
  **not independently verified** until documents are received and checked.
- Local storage in a WebView is still local storage. Real authentication,
  balances and payment verification require the deployed backend; secrets
  belong in server environment variables, never in the app bundle.
- Store review (Google Play / App Store) for lending apps requires
  licensing/compliance declarations. Do not submit until that is resolved.

## Configuration

`capacitor.config.json`:

- `appId`: `bw.co.zaka.app` — **placeholder**. Change it to an identifier
  under a domain Zaka actually controls before creating store listings;
  it cannot be changed after first publication.
- `appName`: `Zaka`
- `webDir`: `www` — the folder Capacitor copies into the native projects.
  This repo is a static site with no build step, so assemble `www/` from
  the frontend files only (do **not** copy `backend/`, `tests/` or
  `admin.html`/`assets/js/admin.js` into a customer build):

  ```sh
  mkdir -p www/assets www/icons
  cp index.html offline.html manifest.webmanifest service-worker.js www/
  cp -r assets/css assets/js assets/images www/assets/
  rm www/assets/js/admin.js
  cp icons/icon.svg icons/icon-192.png icons/icon-512.png www/icons/
  ```

  Note: asset URLs carry a `?v=10` cache-busting query. That works in a
  WebView served over `https://localhost` (Android) / `capacitor://`
  (iOS), but verify the service worker behaviour in the shell — many
  Capacitor apps skip the service worker entirely and rely on app updates.
- Splash: the in-app splash ("Financial Opportunities Made Accessible.")
  auto-transitions after ~1.6s. The native `SplashScreen` plugin config
  matches that duration/colour; generate native splash/icon assets from
  `icons/icon-512.png` with `@capacitor/assets`.

## Setup (when ready)

```sh
npm install @capacitor/core @capacitor/cli
npx cap init Zaka bw.co.zaka.app --web-dir=www   # or keep the committed config
npm install @capacitor/android @capacitor/ios @capacitor/splash-screen
npx cap add android
npx cap add ios        # macOS + Xcode required
npx cap sync
npx cap open android   # Android Studio
```

Re-run the `www/` assembly and `npx cap sync` after every frontend change,
and bump the service-worker cache version (`zaka-v10`) and asset `?v=`
together, as with the PWA.

## Android screenshot protection (FLAG_SECURE, native-only)

In `android/app/src/main/java/bw/co/zaka/app/MainActivity.java` (path
follows the final `appId`), set the flag before `super.onCreate` returns:

```java
package bw.co.zaka.app;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Blocks screenshots, screen recording and the recents thumbnail.
        // Native-only: the PWA/web build cannot do this.
        getWindow().setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE);
    }
}
```

Trade-off to decide deliberately: `FLAG_SECURE` also stops users
screenshotting a reference to share with support. If that matters, apply
the flag only while sensitive screens are shown (via a small Capacitor
plugin toggling the flag from JS) instead of for the whole app.

## iOS privacy screen

In `ios/App/App/AppDelegate.swift`, add a blur/cover view on
`applicationWillResignActive` and remove it on
`applicationDidBecomeActive`, so balances do not appear in the app
switcher. This does not block screenshots while the app is in use; keep
the in-app privacy warning.
