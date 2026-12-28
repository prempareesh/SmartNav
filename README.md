<div align="center">

  <img src="frontend/assets/svg/argus_hero_banner.svg" alt="SmartNav — Argus.AI Assistive Vision Companion" width="100%" />

  <h1>SmartNav (Argus.AI) — AI-Powered Assistive Vision Companion</h1>

  <p><strong>An AI-powered, voice-first assistive vision companion designed to help blind and visually impaired people understand their surroundings, access environmental information, and interact more independently.</strong></p>

  <p>
    <a href="https://smartnav-eight.vercel.app"><img src="https://img.shields.io/badge/Live_Deployment-Vercel-000000?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Deployment" /></a>
    <a href="#8-technology-stack"><img src="https://img.shields.io/badge/Node.js-Serverless_API-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" /></a>
    <a href="#8-technology-stack"><img src="https://img.shields.io/badge/NVIDIA_NIM-Vision_AI-76B900?style=for-the-badge&logo=nvidia&logoColor=white" alt="NVIDIA NIM" /></a>
    <a href="#8-technology-stack"><img src="https://img.shields.io/badge/TensorFlow.js-COCO--SSD-FF6F00?style=for-the-badge&logo=tensorflow&logoColor=white" alt="TensorFlow.js" /></a>
    <a href="#8-technology-stack"><img src="https://img.shields.io/badge/Web_Speech_API-EN_%7C_TE_%7C_HI-0284C7?style=for-the-badge" alt="Multilingual Voice" /></a>
  </p>

</div>

**Live Deployment:** [https://smartnav-eight.vercel.app](https://smartnav-eight.vercel.app)  
**GitHub Repository:** [https://github.com/prempareesh/SmartNav](https://github.com/prempareesh/SmartNav)

Argus.AI combines browser-based computer vision, WebGL low-light enhancement, a voice-first multilingual interface (English, Telugu, and Hindi), an interactive 3D companion, server-side NVIDIA NIM multimodal vision analysis, and an Emergency SOS WhatsApp dispatcher behind a unified pearl-white companion dashboard.

---

## 1. Problem Statement

Visually impaired and blind individuals face daily barriers when navigating physical environments independently:

- **Understanding unfamiliar environments:** Identifying pathway obstacles, room layouts, and directional hazards without continuous human assistance.
- **Identifying nearby objects:** Recognizing everyday items and their positions (left, center, right) in real time.
- **Reading printed information:** Accessing text on medicine labels, prescriptions, signs, and documents independently.
- **Navigating crowded spaces:** Detecting people ahead and estimating queue density in waiting areas or transit lines.
- **Operating in low-visibility conditions:** Interpreting surroundings in dim corridors, evening walkways, or poorly lit rooms.
- **Accessing assistance during emergencies:** Reaching a trusted emergency contact quickly with location context when disoriented or unsafe.

Traditional visual-first apps rely on touch menus, small text, and silent bounding boxes that fail users who navigate primarily through speech and audio feedback.

---

## 2. Proposed Solution

Argus.AI provides a **voice-first AI assistance ecosystem** centered on spoken interaction and modular environmental tools:

- **Voice-First Companion Hub (`frontend/index.html`):** Users can speak naturally using **"Hey Argus"** wake-word activation or **Tap to Speak**, personalize their profile, and receive spoken confirmations in **English (`en-IN`)**, **Telugu (`te-IN`)**, or **Hindi (`hi-IN`)**.
- **Six Focused Assistive Modules:** Dedicated browser modules handle obstacle guidance, on-device object detection, cloud multimodal scene/medicine/OCR reading, queue counting, camera lens diagnostics, and low-light enhancement.
- **Safety & Privacy Boundaries:** Vision inference keys (`NVIDIA_API_KEY`) and Twilio SOS credentials remain strictly server-side inside Vercel serverless routes (`/api/vision` and `/api/sos`).

> **Scope Notice:** Argus.AI is an assistive software companion designed to augment independence. It is **not** a replacement for human caregivers, orientation-and-mobility training, white canes, guide dogs, or certified medical/mobility equipment.

---

## 3. Core Assistive Modules

| Module | Route / File | Purpose | Actual Implementation & Tech | Input → Output | Practical Use Case |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **PathGuide Pro** | `/camera-check` (`frontend/modules/camera-check/index.html`) | Environmental & obstacle awareness with camera checks | WebRTC camera stream + JS canvas analysis + shared `NightVisionCore` (`frontend/assets/js/night-vision-core.js`) | Camera feed → Spoken guidance & visual alerts | Checking immediate path clarity before walking |
| **Object Detection Pro** | `/object-detection-pro` (`frontend/modules/object-detection/index.html`) | Real-time object identification | In-browser TensorFlow.js (`coco-ssd`) with IoU stabilization & Web Speech API | Live video frames → Bounding boxes & spoken object names | Identifying chairs, bottles, phones, or people nearby |
| **VisionAid AI** | `/visual-explanation` (`frontend/modules/visual-explanation/index.html`) | Scene breakdown, medicine reading & OCR | Calls `POST /api/vision` (NVIDIA NIM `nvidia/nemotron-3.5-super-vl-120b-a12b`) with local `coco-ssd` fallback | Captured frame + mode/question → Spoken & displayed explanation | Reading medicine bottles (Asthalin, tablets), signs, or scene context |
| **Queue Detector** | `/queue-detection` (`frontend/modules/queue-detection/index.html`) | People counting & personal-distance guidance | TensorFlow.js person detection + Schmitt-trigger hysteresis & queue metrics | Live video frames → People count, density & spoken distance guidance | Checking how crowded a checkout or service line is |
| **Optima Vision** | `/backend/python/visual-explanation/index.html` | Camera optical quality & image diagnostics | Local Flask + OpenCV/Socket.IO (`backend/python/camera-check/app.py`) & Flask Vision fallback (`backend/python/visual-explanation/app.py`) | Camera frame → Brightness, blur (Laplacian variance), occlusion alerts | Verifying lens is uncovered and in focus before scanning |
| **Night Vision** | `/night-vision` (`frontend/modules/night-vision/index.html`) | Low-light brightness & contrast enhancement | `NightVisionCore` (`frontend/assets/js/night-vision-core.js`) + canvas/filter enhancement (`?mode=ON` supported) | Low-light camera feed → Brightened feed + low-light warnings | Inspecting dimly lit hallways or doorways |

*Note on partial/hybrid features:* `Optima Vision` and the local Flask Vision server (`backend/python/visual-explanation/app.py`) require running the Python/Flask services locally (`backend/python/launcher.py`), whereas the Vercel deployment serves the static frontend modules and Node.js `/api/vision` & `/api/sos` serverless endpoints.

---

## 4. Voice-First Multilingual AI

Implemented in [`frontend/assets/js/companion-controller.js`](frontend/assets/js/companion-controller.js) and [`frontend/assets/js/voice-profile-core.js`](frontend/assets/js/voice-profile-core.js):

1. **Voice Input:** Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) supports **Tap to Speak** and opt-in **Hands-Free Wake Word** listening (`"Hey Argus"`, `"Argus"`, plus localized wake phrases in Telugu and Hindi).
2. **Acoustic Feedback Prevention:** `ArgusSpeechService` suspends active speech recognition before speaking (`speechSynthesis`) to avoid microphone self-triggering loops.
3. **Intent Normalization & Module Routing:** `normalizeInput()` strips conversational prefixes and routes both explicit module names and natural-language intents to all six modules, Profile Setup, or Emergency SOS.
4. **Multilingual Support (`en-IN`, `te-IN`, `hi-IN`):**
   - Header and profile language selectors synchronize `argus_language_preference` in `localStorage`.
   - Automated Node.js tests verify command normalization, routing, and localized confirmation text across English, Telugu, and Hindi phrases (including `"What is in front of me?"`, `"Help me navigate."`, `"నా ముందు ఎవరు ఉన్నారు?"`, and `"मेरे सामने कौन है?"`).
   - `/api/vision` appends Telugu or Hindi response directives when `language` is `te` or `hi`.

---

## 5. Interactive AI Companion & User Profile

- **Interactive 3D Robot (`frontend/assets/js/interactive-3d-robot.js`):** Renders the cyan-accented 3D robot companion (`frontend/assets/img/argus-3d-cyan-robot.png`) on the dashboard with interactive pointer/visual response tied to assistant activity.
- **Voice & Manual Profile Setup (`frontend/assets/js/profile-setup-ui.js`, `frontend/assets/js/voice-profile-core.js`):**
  - Supports voice-guided onboarding (`WELCOME → ASKING → LISTENING → TRANSCRIBING → CONFIRMING → SAVING`) and an accessible manual form.
  - Validates display name and international E.164 phone numbers (`+91...`).
  - Persists user name and emergency contact in `localStorage`, updating the header name and spoken greeting dynamically without reloading.

---

## 6. Emergency SOS

Implemented across the dashboard SOS modal (`frontend/index.html`, `frontend/assets/js/companion-controller.js`) and serverless endpoint [`backend/api/sos.js`](backend/api/sos.js):

- **Countdown & Confirmation:** Triggers an accessible modal with a live countdown (`role="alert"`, `aria-live="assertive"`) so accidental triggers can be cancelled.
- **E.164 Phone Validation & Honest Delivery Status:** Validates `+` international phone numbers, supports **Test Mode** (`isTestMode: true`) for safe simulation without messaging real people, attaches real GPS coordinates (`navigator.geolocation`) only when permitted, and dispatches WhatsApp alerts via Twilio REST API when `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` are configured in Vercel.

---

## 7. System Architecture

<div align="center">
  <img src="frontend/assets/svg/argus_architecture.svg" alt="Argus.AI System Architecture" width="100%" />
</div>

```mermaid
flowchart LR
    U[User Voice / Touch / Camera] --> UI[Argus.AI Dashboard<br/>index.html + companion-controller.js]
    UI -->|SpeechRecognition + Intent Routing| M[Six Assistive Modules]
    UI -->|Profile & Language Prefs| LS[(Browser localStorage)]
    UI -->|SOS Modal + GPS| API_SOS[POST /api/sos<br/>Twilio WhatsApp / Test Mode]

    M -->|PathGuide / Object / Queue / Night Vision| LOCAL[In-Browser Vision<br/>WebRTC + TF.js COCO-SSD + NightVisionCore]
    M -->|VisionAid AI Scan / Question| API_VIS[POST /api/vision<br/>Vercel Serverless Gateway]
    API_VIS -->|Server-side NVIDIA_API_KEY| NIM[NVIDIA NIM Vision<br/>nemotron-3.5-super-vl-120b-a12b]
    NIM --> API_VIS --> M
    LOCAL --> TTS[ArgusSpeechService<br/>Web Speech Synthesis EN/TE/HI]
    M --> TTS --> U
```

---

## 8. Technology Stack

| Layer | Technologies Verified in Repository |
| :--- | :--- |
| **Frontend UI** | Semantic HTML5, CSS3 (`frontend/assets/css/companion-ui.css`, `frontend/assets/css/profile-setup.css`), Vanilla JavaScript (`ES6+`) |
| **Voice & Speech** | Browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`, `SpeechSynthesis`) |
| **On-Device Vision** | WebRTC (`getUserMedia`), HTML5 Canvas, TensorFlow.js (`coco-ssd`), `NightVisionCore` (`frontend/assets/js/night-vision-core.js`) |
| **Cloud Vision & Backend** | Vercel Node.js Serverless Functions (`api/` -> `backend/api/`), NVIDIA NIM API (`nvidia/nemotron-3.5-super-vl-120b-a12b`, fallback `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`), Twilio WhatsApp REST API |
| **Local Python Modules (Optional)** | Python 3, Flask, Flask-CORS, Flask-SocketIO, OpenCV (`cv2`), NumPy, Pillow, `python-dotenv`, `google-generativeai` (`backend/python/launcher.py`, `backend/python/camera-check/app.py`, `backend/python/visual-explanation/app.py`) |
| **Testing & Deployment** | Node.js built-in test runner (`node:test`), Vercel (`vercel.json` static + serverless routing) |

---

## 9. Project Structure

```text
blind-ai/ (SmartNav Git & Vercel root)
├── vercel.json                                 # Vercel builds & routes -> frontend/ & backend/api/
├── backend/
│   ├── package.json                            # Node.js 22.x runtime, @google/genai & test script
│   ├── api/                                    # Node.js serverless handlers (Gemini, NVIDIA, SOS, Config)
│   ├── docs/
│   │   └── PROJECT_AUDIT_REPORT.md
│   ├── python/                                 # Optional local Flask hub & OpenCV/Vision backends
│   │   ├── launcher.py
│   │   ├── camera-check/                       # Local Optima Vision Flask/Socket.IO server
│   │   └── visual-explanation/                 # Local Flask Vision server & .env.example
│   └── tests/                                  # Backend API, security & proxy tests
└── frontend/
    ├── index.html                              # Main pearl-white Argus.AI dashboard & SOS/Profile modals
    ├── assets/
    │   ├── css/                                # Companion, intro stage, profile & SOS styles
    │   ├── img/                                # Robot & UI images
    │   ├── js/                                 # Shared UI, voice profile, SOS, controller & NightVisionCore
    │   ├── screenshots/                        # Verified desktop & mobile UI screenshots
    │   └── svg/                                # README diagrams & banners
    ├── modules/                                # Seven independent assistive browser modules
    │   ├── camera-check/                       # Optima Vision / PathGuide camera check
    │   ├── night-vision/                       # Night Vision & PathGuide navigation
    │   ├── object-detection/                   # TensorFlow.js COCO-SSD Object Detection Pro
    │   ├── queue-detection/                    # Queue Detector & personal-distance guidance
    │   ├── staircase-detection/                # Staircase Detection (NVIDIA Vision AI)
    │   └── visual-explanation/                 # VisionAid AI (Scene, Medicine & OCR)
    └── tests/                                  # Frontend UI, voice, module & accessibility regression tests
```

---

## 10. Installation and Setup

### Prerequisites
- **Node.js 20+** (for running tests and Vercel serverless functions)
- **Python 3.9+** (only needed if running `backend/python/launcher.py` / local Flask backends)
- Modern browser with WebRTC camera and Web Speech API support (Chrome or Edge recommended)

### 1. Clone the Repository
```bash
git clone https://github.com/prempareesh/SmartNav.git
cd SmartNav
```

### 2. Configure Environment Variables (Do Not Commit `.env`)
Copy [`backend/python/visual-explanation/.env.example`](backend/python/visual-explanation/.env.example) to `.env` locally (or configure in **Vercel → Project → Settings → Environment Variables**):

```env
NVIDIA_API_KEY=your_nvidia_nim_api_key
TWILIO_ACCOUNT_SID=your_twilio_sid_optional
TWILIO_AUTH_TOKEN=your_twilio_auth_token_optional
TWILIO_WHATSAPP_NUMBER=whatsapp:+14155238886
```

### 3. Run Locally
For the static frontend + Vercel serverless functions:
```bash
npx vercel dev
```
Or to run the local Python hub launcher (for local Flask tools):
```bash
pip install -r backend/python/visual-explanation/requirements.txt
python3 backend/python/launcher.py
```

---

## 11. API Documentation

### `GET /api/vision` & `POST /api/vision`
- **GET:** Health check returning service status, `primaryModel` (`nvidia/nemotron-3.5-super-vl-120b-a12b`), and `keyConfigured` boolean.
- **POST Request JSON:**
  ```json
  {
    "image": "data:image/jpeg;base64,...",
    "mode": "scene",
    "customPrompt": "",
    "language": "en"
  }
  ```
  - `mode`: `"scene"`, `"medicine"`, `"ocr"`, or `"document"`.
  - `language`: `"en"`, `"te"`, or `"hi"`.
- **POST Response (`200 OK`):**
  ```json
  {
    "success": true,
    "description": "You are on a wide, paved brick pathway...",
    "model": "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "mode": "scene"
  }
  ```
- **Validation & Error Codes:** `400` (missing/invalid base64 image), `405` (unsupported method), `413` (>10 MB payload), `502`/`504` (upstream vision error/timeout), `503` (`NVIDIA_API_KEY` missing).

### `POST /api/sos`
- **POST Request JSON:**
  ```json
  {
    "contactName": "Guardian",
    "phoneNumber": "+919876543210",
    "location": { "latitude": 14.4426, "longitude": 79.9865, "accuracy": 12 },
    "isTestMode": true
  }
  ```
- **Validation & Error Codes:** `200` (`test_mode_success` or `accepted_by_provider`), `400` (missing or non-E.164 `phoneNumber`), `405` (non-POST), `503` (Twilio env vars unconfigured in live mode), `504` (Twilio timeout).

---

## 12. Testing and Validation

Run the complete automated test suite using Node's built-in test runner:
```bash
npm --prefix backend test
```

Verified execution results cover:
- **Voice & Companion Controller (`frontend/tests/companion-ui.test.js`):** Wake word (`"Hey Argus"`), personalized greeting, EN/TE/HI command normalization and natural-language routing across all modules, Emergency SOS trigger, profile sync, and route verification against `vercel.json`.
- **Profile Core & DOM Integration (`frontend/tests/voice-profile.test.js`, `frontend/tests/profile-dom-integration.test.js`):** Storage persistence, E.164 validation, voice state machine, confirmation phrases, and speech synthesis selection.
- **Serverless APIs (`backend/tests/vision-api.test.js`, `backend/tests/sos-api.test.js`, `backend/tests/voice-intent-api.test.js`, `backend/tests/staircase-api.test.js`):** CORS preflight, input validation, live NVIDIA NIM vision inference, SOS Test Mode, and missing-credential guards.

---

## 13. Accessibility

### Implemented Capabilities
- Voice-first operation via **"Hey Argus"** wake-word toggle and **Tap to Speak** button.
- Semantic landmarks (`<header role="banner">`, `<main role="main">`, `<footer role="contentinfo">`), modal dialogs (`role="dialog"`, `aria-modal="true"`), and live announcements (`role="status"`, `aria-live="polite"`, `role="alert"`, `aria-live="assertive"`).
- Keyboard-accessible controls and high-contrast visual hierarchy.
- Spoken camera/error feedback and multilingual confirmations in English, Telugu, and Hindi.

### Honest Limitations
- Full formal **WCAG 2.1 AA/AAA certification** with third-party assistive screen readers (NVDA, VoiceOver, TalkBack) across all six submodules has **not** been formally audited.
- Speech recognition accuracy for Telugu (`te-IN`) and Hindi (`hi-IN`) depends on the user's browser engine (`webkitSpeechRecognition` in Chrome/Edge) and installed OS TTS voices.

---

## 14. Screenshots and Demonstration

### Main Dashboard (Desktop & Mobile)

| Desktop Companion Dashboard | Mobile Companion View |
| :---: | :---: |
| ![Argus.AI Desktop Dashboard](frontend/assets/screenshots/companion_ui_desktop.png) | ![Argus.AI Mobile Dashboard](frontend/assets/screenshots/companion_ui_mobile.png) |

<div align="center">
  <img src="frontend/assets/svg/argus_vision_demo.svg" alt="Argus.AI Interactive Vision Overview" width="100%" />
</div>

*Note on module screenshots:* Real dashboard screenshots (`companion_ui_desktop.png` and `companion_ui_mobile.png`) are included above; dedicated static screenshot files for the individual camera submodules (`Object Detection Pro`, `VisionAid AI`, `Queue Detector`, `Night Vision`, `Optima Vision`) are not stored in `frontend/assets/screenshots/` and can be tested live at [https://smartnav-eight.vercel.app](https://smartnav-eight.vercel.app).

### Reproducible Judge Demonstration Steps
1. Open [https://smartnav-eight.vercel.app](https://smartnav-eight.vercel.app) in Google Chrome.
2. Complete or update your profile (Name & E.164 Emergency Contact) via Voice or **Fill Manually**.
3. Select **English**, **Telugu**, or **Hindi** from the header language selector.
4. Click **Tap to Speak** (or enable **Hands-Free**) and ask *"What is in front of me?"* or *"Help me navigate."*
5. Confirm Argus speaks the confirmation and opens the matching assistive module.
6. In **VisionAid AI** (`/visual-explanation`), allow camera access (or upload an image) and click **Scan for AI Analysis** to hear the spoken NVIDIA NIM result.

---

## 15. Security

- **No committed secrets:** `.env` files are excluded via `.gitignore` and verified absent from Git history.
- **Origin-validated CORS:** `/api/vision` and `/api/sos` enforce an explicit origin allowlist (`smartnav-eight.vercel.app`, `localhost`, `127.0.0.1`, and optional `ALLOWED_ORIGINS` env var) via [`backend/api/_security.js`](backend/api/_security.js) instead of wildcard `*`.
- **Rate limiting & duplicate SOS guard:** `/api/vision` limits bursts (25 req/min per IP) and `/api/sos` limits requests (10 req/min per IP) plus enforces a 60-second per-recipient cooldown for live WhatsApp SOS dispatches (`429 Too Many Requests`).
- **Server-side API isolation:** `NVIDIA_API_KEY`, `TWILIO_ACCOUNT_SID`, and `TWILIO_AUTH_TOKEN` are read exclusively in `/api/vision` and `/api/sos`.
- **Input & payload guards:** `/api/vision` enforces base64 `data:image/` format validation and a 10 MB payload limit; `/api/sos` enforces strict E.164 phone validation; `backend/python/camera-check/app.py` uses `send_from_directory` to prevent path traversal.
- **Sanitized errors:** API error responses avoid returning stack traces or server credentials.

---

## 16. Limitations

- **Browser compatibility:** Web Speech API (`SpeechRecognition`) works best in Chromium-based browsers (Chrome, Edge); Safari/Firefox have partial or no recognition support.
- **Camera & HTTPS:** WebRTC `getUserMedia` requires HTTPS (provided on Vercel) or `localhost` and explicit user camera permission.
- **Network dependency:** VisionAid AI cloud multimodal inference (`NVIDIA NIM`) and live WhatsApp SOS (`Twilio`) require internet connectivity and configured Vercel environment variables (local COCO-SSD acts as an offline object fallback).
- **Local Python tools:** `backend/python/launcher.py` and the Flask apps in `backend/python/camera-check/app.py` and `backend/python/visual-explanation/app.py` are for local Python execution and do not run inside Vercel's static + Node.js runtime.

---

## 17. Future Roadmap

- [ ] Formal end-to-end screen-reader (VoiceOver / TalkBack / NVDA) accessibility audit across all six submodules.
- [ ] Dedicated Playwright browser end-to-end tests with mocked camera streams.
- [ ] Unify `Optima Vision` client-side diagnostics so it works completely offline on Vercel without requiring local Flask.
- [ ] Optional wearable haptic feedback integration (Web Bluetooth).

---

## 18. Contributors and Acknowledgements

- **Author & Owner:** `preampareesh` (`preampareesh@gmail.com`) — [github.com/prempareesh/SmartNav](https://github.com/prempareesh/SmartNav)
- **Built for:** PromptWars × Narayana Engineering College | Hack2Skill AI Code Submission
- **Core Libraries & Services:** NVIDIA NIM Vision API, TensorFlow.js (`coco-ssd`), Twilio WhatsApp API, Vercel Serverless Functions, Node.js, Flask/OpenCV.
