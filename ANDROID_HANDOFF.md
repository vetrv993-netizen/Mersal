# Mersal (`مرسال`) Android 12 Companion — Self-Contained Migration & Handoff Guide

This document prepares the existing **`android-companion/`** Android 12 companion app for migration into a separate **Google AI Studio native Android Build workspace** while keeping the deployed Mersal web app, Node.js/Express backend, customer/appointment/financial data, and Yemen Mobile SIM telephony architecture completely intact.

> **Honest Build & Verification Notice**
> The current workspace runs on a **Node.js 22** container without Java/JDK, Gradle, Kotlin compiler, `adb`, Android Emulator, or Android SDK installed. Therefore, **no Android APK compilation or Android emulator/device execution was performed in this workspace**. All Kotlin, Gradle, Manifest, and backend protocol details below were verified directly against the source files, and Android compilation/testing must be executed in the target native Android Build workspace (or Android Studio).

---

## 1. Preserved Telephony Architecture (Do Not Redesign)

The Android companion implements **direct Yemen Mobile SIM calling** from the user's personal Android 12 phone without Twilio, SIP, GoIP, or Asterisk:

1. **Web App (`مرسال`) + Node.js Backend**: Generates pairing codes, maintains WebSocket link (`/ws/android-bridge`), dispatches dial/hangup commands, and runs **Gemini Live** (`gemini-4-live`) only when answer confirmation is received.
2. **Android Companion (`com.mersal.bridge`)**:
   - Connects outbound over **HTTPS** (`/api/android-bridge/pair`) and persistent **WSS** (`/ws/android-bridge`) using an `AndroidKeyStore`-encrypted device token.
   - Places cellular calls via official `android.telecom.TelecomManager.placeCall(...)`, preferring the Yemen Mobile `PhoneAccountHandle`.
   - Uses `BridgeInCallService` (`android.telecom.InCallService` via `RoleManager.ROLE_DIALER` / Temporary Default Dialer) to detect true remote pickup (`Call.STATE_ACTIVE`).
   - **Critical Android 12 Call-State Guard**: Standard `TelephonyManager.CALL_STATE_OFFHOOK` fires immediately when dialing starts (before the remote party answers). Both the Android client (`CallBridgeService` / `BridgeInCallService`) and backend (`isConfirmedAnswer()` in `server/androidBridge.ts`) enforce that Gemini Live audio **never starts** unless `phase == "active"`, `answerConfirmed == true`, and `answerSource` is `"incall_service"` (or `"manual_web"`).
   - **Experimental Audio Path (`ExperimentalAudioBridge`)**: Because unrooted Android 12 blocks `VOICE_CALL` / `VOICE_DOWNLINK` capture and `VOICE_UPLINK` injection, the bridge routes active calls to `CallAudioState.ROUTE_SPEAKER` and bridges speakerphone acoustic audio via `AudioRecord` (16 kHz mono PCM16, `VOICE_COMMUNICATION` + AEC + NS) and `AudioTrack` (24 kHz mono PCM16) on a dedicated playback thread backed by a bounded queue (`LinkedBlockingDeque(48)`).

---

## 2. Complete `android-companion/` File Inventory

Total project files in `android-companion/`: **18 files** (0 XML layout files — all UI is currently constructed programmatically in Kotlin).

### Gradle & Build Configuration
| File | Purpose / Key Settings |
| :--- | :--- |
| `android-companion/build.gradle.kts` | Root plugins: `com.android.application` `8.2.2`, `org.jetbrains.kotlin.android` `1.9.22` |
| `android-companion/settings.gradle.kts` | `rootProject.name = "MersalAndroidBridge"`, `include(":app")`, Google & MavenCentral repos |
| `android-companion/gradle.properties` | `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8`, `android.useAndroidX=true`, `android.nonTransitiveRClass=true` |
| `android-companion/gradle/wrapper/gradle-wrapper.properties` | Gradle distribution `gradle-8.5-bin.zip` |
| `android-companion/app/build.gradle.kts` | `namespace = "com.mersal.bridge"`, `applicationId = "com.mersal.bridge"`, `compileSdk = 34`, `minSdk = 26`, `targetSdk = 33`, `versionCode = 1`, `versionName = "1.0.0"`, `buildConfig = false`, `JavaVersion.VERSION_17`, `jvmTarget = "17"`, release `isMinifyEnabled = true` |
| `android-companion/app/proguard-rules.pro` | `-keep class com.mersal.bridge.** { *; }` |

### Dependencies (`app/build.gradle.kts`)
- `androidx.core:core-ktx:1.12.0`
- `androidx.appcompat:appcompat:1.6.1`
- `com.google.android.material:material:1.11.0`
- `org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3`
- `com.squareup.okhttp3:okhttp:4.12.0`

### Manifests & Resources
| File | Details |
| :--- | :--- |
| `android-companion/app/src/main/AndroidManifest.xml` | `android.hardware.telephony` (`required="true"`), `allowBackup="false"`, `supportsRtl="true"`, `usesCleartextTraffic="false"`, `MainActivity` (LAUNCHER + `ACTION_DIAL` filters required for `ROLE_DIALER`), `CallControlActivity` (`exported="false"`, `showOnLockScreen="true"`), `CallBridgeService` (`foregroundServiceType="phoneCall\|microphone"`), `BridgeInCallService` (`exported="true"`, `BIND_INCALL_SERVICE`, `IN_CALL_SERVICE_UI=true`) |
| `android-companion/app/src/debug/AndroidManifest.xml` | Debug-only manifest merger override: `android:usesCleartextTraffic="true"` (`tools:replace="android:usesCleartextTraffic"`) for local HTTP/LAN testing |
| `android-companion/app/src/main/res/values/strings.xml` | `app_name`: `جسر مرسال (Android 12)` |
| `android-companion/app/src/main/res/values/themes.xml` | `Theme.Mersal` extending `Theme.Material3.Light.NoActionBar` (`#0F766E` primary, `#0F172A` status bar) |
| `android-companion/app/src/main/res/drawable/ic_launcher.xml` | Vector launcher icon (`48dp` `#0F766E` rounded badge + white phone glyph) |

### Kotlin Source Files (`app/src/main/java/com/mersal/bridge/`)
| Class | Role |
| :--- | :--- |
| `MainActivity.kt` | Pairing UI (paste `?mode=phone&pair=...` URL or enter HTTPS URL + 6-digit code + optional Yemen Mobile SIM number), runtime permissions (`CALL_PHONE`, `READ_PHONE_STATE`, `ANSWER_PHONE_CALLS`, `RECORD_AUDIO`, `READ_PHONE_NUMBERS`, `POST_NOTIFICATIONS`), Temporary Default Dialer request (`RoleManager.ROLE_DIALER`), service toggle, and unpair action |
| `CallControlActivity.kt` | Dark lock-screen-capable in-call screen (`#0F172A`) displaying counterparty phone, call phase, speakerphone toggle, and hangup button |
| `CallBridgeService.kt` | Foreground Service managing `OkHttpClient` WSS connection to `/ws/android-bridge`, 15s heartbeats, 4s auto-reconnect (except HTTP `401` or `"unpaired"`), Yemen Mobile `PhoneAccountHandle` selection, `TelecomManager.placeCall`, Android 12 `TelephonyCallback` fallback (strictly blocking `CALL_STATE_OFFHOOK` from emitting `active`), and `ExperimentalAudioBridge` lifecycle |
| `BridgeInCallService.kt` | `InCallService` binding when app holds `ROLE_DIALER`; launches `CallControlActivity`, maps `STATE_DIALING`/`STATE_CONNECTING`/`STATE_RINGING`/`STATE_ACTIVE`/`STATE_DISCONNECTED`, enables speakerphone + `ExperimentalAudioBridge` only on `STATE_ACTIVE`, sends `answerConfirmed=true, answerSource="incall_service"` |
| `ExperimentalAudioBridge.kt` | Dedicated `MersalMicCapture` thread (`AudioRecord` 16 kHz mono PCM16, 1280-byte / 40 ms frames, AEC/NS, half-duplex playback gate `agentSpeakingUntilMs`) + dedicated `MersalAudioPlayback` thread (`AudioTrack` 24 kHz mono PCM16, `LinkedBlockingDeque(48)`, epoch-based barge-in flush) |
| `TokenStore.kt` | Stores server URL, WS URL, device ID, SIM number, and AES-256-GCM encrypted `deviceToken` in `SharedPreferences("mersal_bridge_store")` backed by `AndroidKeyStore` alias `mersal_bridge_token_key` |

---

## 3. Deployed Backend Connection & Protocol Specification

The migrated Android companion connects directly to the existing deployed Mersal server. **Do not alter URLs, endpoints, or JSON schemas.**

### 3.1 Production & Development URLs
- **Shared App URL (Required for external Android app)**:
  `https://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app`
- **Production WebSocket Bridge URL**:
  `wss://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app/ws/android-bridge`
- **Dev App URL (Browser-Gated — Do NOT use from native Android)**:
  `https://ais-dev-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app`
  *(Returns an HTML sign-in page / HTTP `302` to unauthenticated external clients. `MainActivity.kt` checks for leading `<` or `302` and instructs the user to pair against the Shared App URL.)*

---

### 3.2 Pairing-Code & Device-Token Flow (HTTPS)

1. **Web Admin generates a 6-digit pairing code** (already implemented on the web dashboard, `POST /api/android-bridge/pair-code`, requires admin Bearer token).
   - Code is single-use, 6 numeric digits, valid for **15 minutes**, with a **5-attempt brute-force lockout**.
   - Dashboard shows either the 6-digit code or a full link `?mode=phone&pair=123456` for pasting into the Android app.

2. **Android app pairs with backend** (`POST /api/android-bridge/pair` — intentionally open to pairing device with valid 6-digit code):
   - **URL**: `https://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app/api/android-bridge/pair`
   - **Headers**: `Content-Type: application/json`
   - **Request Body**:
     ```json
     {
       "pairingCode": "123456",
       "deviceName": "Xiaomi Redmi Note 11",
       "deviceModel": "2201117TG",
       "androidVersion": "12",
       "simNumber": "+967770000000",
       "simCarrier": "يمن موبايل (Yemen Mobile)"
     }
     ```
     *(Backend also accepts `pairingCode` containing `?mode=phone&pair=123456` and extracts the 6 digits.)*
   - **Success Response (`HTTP 201`)**:
     ```json
     {
       "deviceId": "dev-...",
       "deviceToken": "<64-char-hex-random-token>",
       "wsUrl": "wss://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app/ws/android-bridge",
       "androidBridge": { "...": "sanitized bridge status without token hashes" }
     }
     ```
   - **Failure Response (`HTTP 400`)**: `{ "error": "..." }`
   - **Client Persistence**: `TokenStore.savePairing(...)` encrypts `deviceToken` using `AES/GCM/NoPadding` (`AndroidKeyStore`) and saves `serverUrl`, `wsUrl`, `deviceId`, and `simNumber`. The server stores only `SHA-256(deviceToken)`.

> **Web Admin Endpoints (Backend-to-Web only; Android client never calls these)**:
> `POST /api/android-bridge/unpair`, `PUT /api/android-bridge/config`, `POST /api/android-bridge/dial`, `POST /api/android-bridge/hangup` (all gated by `requireAdminAuth`).

---

### 3.3 WebSocket Authentication Handshake (`/ws/android-bridge`)

Endpoint: `wss://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app/ws/android-bridge`

The backend (`server.ts` upgrade handler) supports two authentication modes:

1. **Primary Mode (Used by `CallBridgeService.kt`) — HTTP Upgrade Header**:
   - Send `Authorization: Bearer <deviceToken>` (or `x-device-token: <deviceToken>`) on the WebSocket HTTP upgrade request.
   - If invalid: server immediately responds `HTTP/1.1 401 Unauthorized` and destroys the socket (`CallBridgeService` treats `401` as terminal and does **not** reconnect until re-paired).
   - If valid: server upgrades the socket and attaches it directly via `attachDeviceSocket(ws)` (no `auth:ok` frame is sent in this mode; Android immediately sends `device:hello` inside `onOpen`).
2. **Fallback Mode — First-Message JSON Auth**:
   - If no token header is sent at upgrade, client must send within **6 seconds**:
     ```json
     { "type": "auth", "deviceToken": "<deviceToken>" }
     ```
   - Server validates and replies `{ "type": "auth:ok", "deviceId": "<deviceId>" }`, or closes with code `4001`.

**Close / Unpair Behavior**:
- When web admin unpairs: server closes socket with code `1000`, reason `"Device unpaired"`. `CallBridgeService.onClosing` sees `"unpaired"`, calls `tokenStore.clearPairing()`, and calls `stopSelf()`.
- When a new device socket connects: server closes the previous one with code `1000`, reason `"Replaced by newer companion session"`.

---

### 3.4 WebSocket Message Protocol

#### A. Android Device -> Server
1. **Presence / Capabilities (`device:hello` on connect, `device:heartbeat` every 15s)**:
   ```json
   {
     "type": "device:hello",
     "deviceName": "Xiaomi Redmi Note 11",
     "deviceModel": "2201117TG",
     "androidVersion": "12",
     "simNumber": "+967770000000",
     "simCarrier": "يمن موبايل (Yemen Mobile)",
     "isDefaultDialer": true,
     "reliableAnswerDetection": true,
     "hasCallPermissions": true,
     "hasAudioPermissions": true
   }
   ```
2. **Call Lifecycle (`call:state`)**:
   ```json
   {
     "type": "call:state",
     "callId": "call-...",
     "phase": "command_sent | dialing | ringing | active | disconnected | failed | idle",
     "reason": "optional diagnostic or failure message",
     "durationSeconds": 42,
     "answerConfirmed": true,
     "answerSource": "incall_service | manual_web | telephony_fallback"
   }
   ```
   - **Rule**: Emit `phase: "active"` ONLY when `BridgeInCallService` observes `Call.STATE_ACTIVE` (`answerConfirmed: true, answerSource: "incall_service"`). Never emit `"active"` from `TelephonyManager.CALL_STATE_OFFHOOK`.
   - On `disconnected` / `failed`, always stop `ExperimentalAudioBridge` and restore speakerphone to `false`.
3. **Microphone Audio Stream (`audio:in`)**:
   ```json
   {
     "type": "audio:in",
     "callId": "call-...",
     "pcm16kBase64": "<base64 PCM16 signed little-endian 16kHz mono (1280 bytes / 40ms)>"
   }
   ```
   - Server forwards directly to `liveSession.sendRealtimeInput({ audio: { data, mimeType: 'audio/pcm;rate=16000' } })` while Gemini Live session is open.

#### B. Server -> Android Device
1. **Heartbeat Ack (`server:ack`)**:
   ```json
   { "type": "server:ack", "timestamp": "2026-12-05T12:00:00.000Z" }
   ```
2. **Place Outbound SIM Call (`command:dial`)**:
   ```json
   {
     "type": "command:dial",
     "callId": "call-...",
     "toPhone": "770464353",
     "displayPhone": "+967770464353",
     "counterpartyName": "اسم العميل",
     "experimentalSpeakerBridge": true
   }
   ```
   - `toPhone` is normalized by `server/telephony.ts` to 9-digit local format (`77xxxxxxx`/`78xxxxxxx`/`71xxxxxxx`/`73xxxxxxx`/`70xxxxxxx`) for reliable dialing on Yemen Mobile SIMs.
3. **Terminate Call (`command:hangup`)**:
   ```json
   { "type": "command:hangup", "callId": "call-..." }
   ```
4. **Agent Speech Audio (`audio:out`)**:
   ```json
   {
     "type": "audio:out",
     "callId": "call-...",
     "pcm24kBase64": "<base64 PCM16 signed little-endian 24kHz mono>"
   }
   ```
5. **Barge-In / Playback Flush (`audio:interrupted`)**:
   ```json
   { "type": "audio:interrupted", "callId": "call-..." }
   ```
   - Must immediately clear buffered audio frames, increment `playbackEpoch`, and pause/flush `AudioTrack`.

---

## 4. Component Adaptation Matrix for AI Studio Native Android Workspace

| Current Component | Current Implementation | Adaptation Needed for AI Studio Compose Workspace |
| :--- | :--- | :--- |
| XML Layouts (`res/layout/*`) | **None exist (0 files)** — UI built with `ScrollView`/`LinearLayout` in code | None to migrate away from; replace programmatic Views in both Activities with `@Composable` screens |
| `MainActivity.kt` | Extends `AppCompatActivity`, builds Views imperatively, holds `CoroutineScope` + `OkHttpClient` | Migrate base class to `androidx.activity.ComponentActivity`, wrap UI in `setContent { MersalTheme { ... } }` with `CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl)`. Keep `TokenStore`, OkHttp pairing POST, link parser, permission launcher, `RoleManager.ROLE_DIALER` launcher, and `CallBridgeService` start/stop |
| `CallControlActivity.kt` | Extends `AppCompatActivity`, updates `TextView` via static `WeakReference` callbacks (`updateStatus`, `notifyCallEnded`) | Migrate base class to `ComponentActivity` + `setContent`. Replace `WeakReference<CallControlActivity>` UI mutations with a shared `MutableStateFlow<CallUiState>` (e.g., inside `CallBridgeStateHolder` or companion state) collected via `collectAsState()`. Keep `showOnLockScreen="true"`, speakerphone toggle, and hangup |
| `res/values/themes.xml` | Uses `Theme.Material3.Light.NoActionBar` (requires Material Components library) | Either keep `com.google.android.material:material` or switch parent to `android:Theme.Material.Light.NoActionBar` when pure Jetpack Compose Material 3 handles theming |
| `CallBridgeService.kt` | Android Foreground `Service` (`phoneCall\|microphone`), WSS client, Telecom/Telephony hooks | **Preserve intact** — add only lightweight state emissions (`MutableStateFlow`) alongside or wrapping `onStatusChanged` for Compose |
| `BridgeInCallService.kt` | Android `InCallService`, `Call.Callback`, `STATE_ACTIVE` gate, speaker routing | **Preserve intact** — ensure `BridgeInCallService` remains registered in `AndroidManifest.xml` with `exported="true"` and `BIND_INCALL_SERVICE` |
| `ExperimentalAudioBridge.kt` | Multi-threaded `AudioRecord`/`AudioTrack` + `LinkedBlockingDeque(48)` | **Preserve intact** — zero UI dependency |
| `TokenStore.kt` | `AndroidKeyStore` AES-256-GCM + `SharedPreferences` | **Preserve intact** — zero UI dependency |
| `AndroidManifest.xml` (main & debug) | Dialer `ACTION_DIAL` filters, FGS types, permissions, release HTTPS-only vs debug HTTP override | **Preserve intact** — critical for Android 12 `ROLE_DIALER` eligibility and `startForeground` type checks |

---

## 5. Step-by-Step Jetpack Compose Migration Guide

### Step 1: Update `android-companion/app/build.gradle.kts`
Enable Compose while keeping `minSdk = 26`, `targetSdk = 33`, `compileSdk = 34`, `kotlinx-coroutines-android`, and `okhttp`:

```kotlin
// Inside android { ... }
buildFeatures {
    buildConfig = false
    compose = true
}
composeOptions {
    // Compatible with Kotlin 1.9.22 already configured in root build.gradle.kts
    kotlinCompilerExtensionVersion = "1.5.10"
}
```
*(If the target AI Studio Android workspace uses Kotlin 2.0+, replace `composeOptions` with the `org.jetbrains.kotlin.plugin.compose` plugin instead.)*

Add Compose dependencies alongside the existing `core-ktx`, `coroutines`, and `okhttp3` dependencies:
```kotlin
val composeBom = platform("androidx.compose:compose-bom:2024.04.01")
implementation(composeBom)
implementation("androidx.activity:activity-compose:1.8.2")
implementation("androidx.compose.ui:ui")
implementation("androidx.compose.ui:ui-tooling-preview")
implementation("androidx.compose.material3:material3")
implementation("androidx.lifecycle:lifecycle-runtime-compose:2.7.0")
```

### Step 2: Introduce Observable State for Compose UI
Create a small reactive holder (or `StateFlow` properties) so background services never touch View references directly:
- Bridge connection status (`isPaired`, `isServiceRunning`, `isWsConnected`, `deviceId`, `statusMessage`, `hasCallPerm`, `hasAudioPerm`, `isDefaultDialer`) updated by `CallBridgeService.onStatusChanged` and `onResume()`.
- Active call UI state (`phone`, `statusLabel`, `speakerEnabled`, `callEndedEvent`) updated by `BridgeInCallService` and collected in `CallControlActivity`.

### Step 3: Migrate `MainActivity.kt` to `ComponentActivity` + Compose
- Change `class MainActivity : AppCompatActivity()` to `class MainActivity : ComponentActivity()`.
- Keep `permLauncher` (`ActivityResultContracts.RequestMultiplePermissions`), `roleLauncher` (`ActivityResultContracts.StartActivityForResult`), `pasteFromClipboardAndPair()`, `tryExtractFromLink()`, `performPairing()`, `requestAllPermissions()`, `requestTemporaryDefaultDialer()`, and `toggleService()`.
- Replace `ScrollView`/`LinearLayout` construction in `onCreate` with:
  ```kotlin
  setContent {
      CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
          MaterialTheme {
              MersalBridgeHomeScreen(
                  state = uiState,
                  onPasteAndPair = ::pasteFromClipboardAndPair,
                  onPairManual = ::performPairing,
                  onRequestPermissions = ::requestAllPermissions,
                  onRequestDialerRole = ::requestTemporaryDefaultDialer,
                  onOpenDefaultAppsSettings = {
                      startActivity(Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS))
                  },
                  onToggleService = ::toggleService,
                  onUnpair = {
                      CallBridgeService.stopBridge(this@MainActivity)
                      tokenStore.clearPairing()
                      refreshUiStatus()
                  }
              )
          }
      }
  }
  ```
- **Keep RTL layout (`LayoutDirection.Rtl`)** and the Android 12 limitation notice (`STATE_ACTIVE` requirement & speakerphone audio warning) visible in the home screen.

### Step 4: Migrate `CallControlActivity.kt` to `ComponentActivity` + Compose
- Change `class CallControlActivity : AppCompatActivity()` to `class CallControlActivity : ComponentActivity()`.
- Keep `android:showOnLockScreen="true"` and `android:launchMode="singleTop"` in `AndroidManifest.xml`.
- Render the dark (`#0F172A`) active-call card with `phone`, live `status` (`جاري الطلب...` / `يرن الآن...` / `تم الرد — مكبر الصوت التجريبي نشط`), speaker toggle calling `BridgeInCallService.enableSpeakerphone(speakerEnabled)`, and red hangup button calling `BridgeInCallService.hangupCurrentCall(); finish()`.
- Trigger `finish()` via `LaunchedEffect(callEnded)` when `BridgeInCallService.onCallRemoved` signals call completion.

### Step 5: Verify `AndroidManifest.xml` Dialer Eligibility
Confirm these manifest entries remain unchanged after Compose migration, otherwise Android 12 `RoleManager.isRoleAvailable(ROLE_DIALER)` / grant dialog will silently reject the app:
- `MainActivity` keeps both `ACTION_DIAL` intent filters (one without data scheme, one with `android:scheme="tel"`).
- `BridgeInCallService` keeps `android:exported="true"`, `android:permission="android.permission.BIND_INCALL_SERVICE"`, `<meta-data android:name="android.telecom.IN_CALL_SERVICE_UI" android:value="true" />`, and `<intent-filter><action android:name="android.telecom.InCallService" /></intent-filter>`.
- `CallBridgeService` keeps `android:foregroundServiceType="phoneCall|microphone"`.

### Step 6: Build & Test in the Target Native Android Workspace
Once imported into the AI Studio native Android Build workspace (or Android Studio):
1. Sync Gradle (`Gradle 8.5`, `AGP 8.2.2`, `compileSdk 34`).
2. Build debug APK (`./gradlew :app:assembleDebug` -> expected path `android-companion/app/build/outputs/apk/debug/app-debug.apk`).
3. Verify `ROLE_DIALER` prompt and runtime permissions on an Android 12 device with a **Yemen Mobile SIM**.
4. Pair using the Shared App URL (`https://ais-pre-a22b5yz2f6dt5lpunvdscw-215546461119.europe-west2.run.app`) and a 6-digit code from the web dashboard's **إعدادات الوكيل** page.
5. Place a real test call and confirm:
   - Audio bridge stays silent during `dialing` and `ringing`.
   - `BridgeInCallService` transitions to `STATE_ACTIVE` only when the remote recipient answers.
   - `ExperimentalAudioBridge` speakerphone/microphone quality and barge-in interruption behave acceptably on physical hardware.

---

## 6. Security Exclusions Checklist

The handoff source package (`mersal-android-companion-handoff.tar.gz`) contains **zero secrets or runtime credentials**. Specifically excluded:
- `.env`, `.env.local`, `.env.*`
- `GEMINI_API_KEY`, `MERSAL_ADMIN_PASSWORD`, or any API keys
- `data/agent-state.json`, `data/bridge-auth.json`, or any customer/financial/device-token records
- Keystore / APK signing files (`*.jks`, `*.keystore`, `keystore.properties`)
- Build caches / binaries (`.gradle/`, `build/`, `*.apk`, `*.aab`)
- Website frontend (`src/`) and Node.js backend (`server/`, `server.ts`)
