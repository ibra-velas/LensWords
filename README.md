<div align="center">

<img src="./public/icon.svg" alt="LensWords Icon" width="84" height="84" />

# LensWords

**Point your camera at the real world. Learn English vocabulary — 100% on-device.**  
**Apunta tu cámara al mundo real. Aprende vocabulario en inglés — 100% en tu dispositivo.**

[![Live Demo](https://img.shields.io/badge/Live_Demo-GitHub_Pages-2563EB?style=for-the-badge&logo=githubpages&logoColor=white)](https://ibra-velas.github.io/LensWords/)
[![React 19](https://img.shields.io/badge/React-19-0891B2?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind_CSS-v4-16A34A?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![ONNX + WebGPU](https://img.shields.io/badge/On--Device_AI-WebGPU_%2F_WASM-EF4444?style=for-the-badge&logo=onnx&logoColor=white)](https://onnxruntime.ai/)
[![PWA Ready](https://img.shields.io/badge/PWA-Offline_Ready-F59E0B?style=for-the-badge&logo=pwa&logoColor=white)](https://vite-pwa-org.netlify.app/)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-6366F1?style=for-the-badge)](./LICENSE)

[English](#-english) · [Español](#-español) · [Live App](https://ibra-velas.github.io/LensWords/)

</div>

---

### Preview / Vista previa

<div align="center">
  <table>
    <tr>
      <td align="center" width="33%">
        <img src="./docs/screenshots/mobile-words-light.png" alt="Mis Palabras - Mobile Light Mode" width="240" /><br />
        <sub><b>Mis Palabras</b> · Mobile Light</sub>
      </td>
      <td align="center" width="33%">
        <img src="./docs/screenshots/mobile-practice-dark.png" alt="Practicar 3D Flashcards - Mobile Dark Mode" width="240" /><br />
        <sub><b>Practicar (SM-2)</b> · Mobile Dark</sub>
      </td>
      <td align="center" width="33%">
        <img src="./docs/screenshots/mobile-streak-light.png" alt="Racha Diaria - Daily Streak Modal" width="240" /><br />
        <sub><b>Racha Diaria</b> · 7-Day Tracker</sub>
      </td>
    </tr>
  </table>
  <br />
  <img src="./docs/screenshots/desktop-words-dark.png" alt="LensWords Desktop Dark Mode" width="820" />
  <br />
  <sub><b>Desktop View</b> · Dark Mode (3-column visual vocabulary grid)</sub>
</div>

---

## 🇬🇧 English

### What is LensWords?

**LensWords** is a mobile-first **Progressive Web App (PWA)** that turns your surroundings into an interactive English–Spanish vocabulary trainer. Point your phone or webcam at everyday objects, detect and crop them with **on-device computer vision**, save them to your personal vocabulary collection with Spanish translations and IPA pronunciation, and master them through spaced-repetition flashcards, quizzes, and audio dictation.

Everything runs **100% locally in your browser** — no backend, no accounts, no API keys, and your camera frames never leave your device.

```mermaid
flowchart LR
    A["1. Scan (Camera / Photo)"] --> B["2. Detect & Refine (YOLOv8s + MobileCLIP)"]
    B --> C["3. Save Word + Cropped Photo (IndexedDB)"]
    C --> D["4. Practice (Flashcards · Quiz · Dictation)"]
    D --> E["5. SM-2 Mastery & Daily Streak"]
    E -.-> A
```

### Key Features

- **Immersive On-Device Vision Scanner (`Escanear`)**
  - **Dual-Stage Local AI:** Real-time object detection with **YOLOv8s Open Images V7 (601 classes)** via ONNX Runtime Web (**WebGPU** with automatic **WASM** fallback) + zero-shot refinement with **MobileCLIP-S0** in Web Workers.
  - **Fast Fallback Engine:** Switch anytime to **MediaPipe** (EfficientDet-Lite2 + EfficientNet-Lite2) for lighter devices.
  - **Boxes-Only & Drag-to-Box:** Tap any bounding box, freeze the frame, draw a custom box around *any* object, or tap **Identify Center (CLIP)** for items outside standard boxes.
  - **Scene Packs:** Tailor MobileCLIP's 321-word vocabulary to your room (`All`, `Desk & Tech`, `Barber & Beauty`, `Kitchen & Food`, `Home & Tools`, `Personal`, `Outdoors`).
  - **Photo Upload Fallback:** Detect and study objects from existing photos on any device.

- **Personal Visual Vocabulary (`Mis Palabras`)**
  - **Visual Cards + Compact List:** Thumb-friendly cards displaying your cropped photo, English word, IPA, Spanish translation, category, mastery badge, and one-tap pronunciation.
  - **Smart Organization:** Search in English or Spanish, filter by due/mastery status chips or category, sort, detect duplicates automatically, add words manually, and **export to CSV**.
  - **Focused Study:** Select specific words to launch a targeted practice session.

- **Playful Practice Studio (`Practicar`)**
  - **3D Flip Flashcards:** Switch between `Photo/ES → EN` and `EN → ES`, listen to audio hints, and rate recall (`Again`, `Hard`, `Good`, `Easy`) using an integrated **SM-2 Spaced Repetition** scheduler.
  - **4-Choice Photo Quiz:** Identify objects from 4 smart choices with instant visual feedback and optional Spanish hints.
  - **Listen & Type Dictation:** Train listening and spelling with **US / UK** accents and **0.75× slow playback**.
  - **Real Daily Streak (`🔥`):** Persisted daily learning streak with a 7-day visual tracker and personal best record.

- **Mobile-First Experience & Theme**
  - Ergonomic thumb-zone controls (`≥ 44–48px` tap targets), mobile bottom navigation, and one-handed bottom sheets.
  - Full **Light / Dark / System** theme support and Spanish UI designed for Spanish speakers learning English.
  - Installable **PWA** with Workbox caching for offline use.

### Engineering Highlights

- **Zero-Backend Dual-Stage AI Pipeline:** Runs `YOLOv8s-OIV7` (601 object classes) and `MobileCLIP-S0` zero-shot classification completely in the browser with **WebGPU** acceleration and automatic **WASM** fallback — zero server costs, zero API keys, and full privacy.
- **60 fps UI via Web Workers + Multi-Frame Stabilization:** Offloads heavy ONNX tensor inference to dedicated Web Workers and smooths live bounding boxes with a multi-frame tracker (`detectionTracker.ts`) to prevent jitter.
- **Cross-Browser Camera Resilience:** Renders live camera frames through a 2D Canvas mirror with automated green-frame diagnostics to bypass Chromium hardware video overlay issues on Windows, plus instant Photo Upload fallback.
- **Offline-First Persistence & Spaced Repetition:** Stores cropped thumbnails and vocabulary records locally in **IndexedDB (Dexie)**, powers adaptive review scheduling with the **SM-2 algorithm**, and caches models/assets via Workbox PWA.
- **Thumb-First Mobile UX:** Designed around `≥ 44–48px` ergonomic tap targets, native-style camera shutter controls, one-handed bottom sheets, zero-flash Light/Dark/System theming, and a real daily streak tracker.

### Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.7, Vite 6, Tailwind CSS v4, Lucide Icons |
| **On-Device AI** | ONNX Runtime Web (WebGPU/WASM), YOLOv8s-OIV7, MobileCLIP-S0, MediaPipe Tasks Vision |
| **Storage** | IndexedDB via Dexie (`dexie` + `dexie-react-hooks`), `localStorage` (theme & streak) |
| **Audio** | Browser Web Speech API (`en-US` & `en-GB`) |
| **PWA & CI/CD** | `vite-plugin-pwa` (Workbox), GitHub Actions → GitHub Pages |

### Getting Started Locally

#### Prerequisites
- **Node.js 20+** (Node 22 recommended) and **npm**

#### Installation & Development
```bash
# 1. Clone the repository
git clone https://github.com/ibra-velas/LensWords.git
cd LensWords

# 2. Install dependencies
npm install

# 3. Start the dev server (exposed on your local network)
npm run dev
```

Open `http://localhost:5173` on your computer.

> **Testing Live Camera on Mobile:** Mobile browsers require **HTTPS** (or `localhost`) to access the live camera. To test on a phone with live camera, either use the live GitHub Pages URL (`https://ibra-velas.github.io/LensWords/`), forward port `5173` over USB (`chrome://inspect/#devices` on Android), or run a temporary HTTPS tunnel to `http://localhost:5173`.

#### Production Build
```bash
npm run build
npm run preview
```

### Project Structure

```text
LensWords/
├── .github/workflows/deploy.yml     # Automated GitHub Pages deployment
├── public/
│   ├── icon.svg                     # PWA & app icon
│   └── models/                      # Local ONNX detector & MobileCLIP vocab embeddings
└── src/
    ├── App.tsx                      # App shell, navigation, theme & streak header
    ├── components/
    │   ├── CameraScanner.tsx        # Immersive viewfinder, boxes, drag-to-box & settings sheet
    │   ├── VocabularyTable.tsx      # Visual cards & compact list, filters, CSV export
    │   ├── FlashcardsPractice.tsx   # Flashcards (SM-2), 4-choice Quiz & Dictation
    │   ├── QuickSaveModal.tsx       # Bottom-sheet save flow with CLIP suggestions & duplicate check
    │   ├── EditWordModal.tsx        # Bottom-sheet word editor
    │   └── StreakModal.tsx          # 7-day daily streak overview
    ├── data/                        # Offline EN–ES dictionary, OIV7 classes & categories
    ├── db/database.ts               # Dexie IndexedDB schema, SM-2 scheduler & CSV export
    ├── engines/                     # YOLOv8s-OIV7 & MobileCLIP-S0 Web Workers
    ├── hooks/                       # useObjectDetector, useTheme, useDailyStreak
    └── utils/                       # Detection tracker, image crop, speech & Spanish labels
```

### Deployment

Every push to `main` automatically builds the PWA (with `VITE_BASE_PATH=/LensWords/`) and publishes it to GitHub Pages via `.github/workflows/deploy.yml`.

### License & Third-Party AI Models

LensWords is licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)**. Third-party pretrained AI models retain their original licenses:

| Component | Provider | License | Notes |
| :--- | :--- | :--- | :--- |
| **LensWords App** | Ibrahim Velasquez | [AGPL-3.0](./LICENSE) | Open-source web application |
| **YOLOv8s-OIV7** (`yolov8s-oiv7.onnx`) | Ultralytics | AGPL-3.0 | Bundled on-device object detector |
| **MobileCLIP-S0** (`Xenova/mobileclip_s0`) | Apple / Xenova | Apple AMLR | **Non-commercial / research & educational use only** |
| **MediaPipe Vision** | Google | Apache-2.0 | Fast fallback detector & classifier |

> Because MobileCLIP-S0 is governed by the Apple Machine Learning Research (AMLR) license, this project in its default configuration is intended for **personal, educational, and non-commercial portfolio use**.

---

## 🇪🇸 Español

### ¿Qué es LensWords?

**LensWords** es una **Progressive Web App (PWA)** diseñada *mobile-first* que convierte tu entorno real en un entrenador interactivo de vocabulario **inglés–español**. Apunta la cámara de tu celular o computadora hacia objetos cotidianos, identifícalos con **visión por computadora local**, guárdalos con su foto recortada, traducción al español y pronunciación IPA, y domínalos con tarjetas de repaso espaciado, quizzes y dictado.

Todo corre **100% en tu dispositivo**: sin servidores externos, sin cuentas, sin claves de API y tus fotos nunca salen del navegador.

### Funcionalidades principales

- **Escáner IA inmersivo (`Escanear`)**
  - **IA local en dos etapas:** Detección en tiempo real con **YOLOv8s Open Images V7 (601 clases)** usando ONNX Runtime Web (**WebGPU** con respaldo automático en **WASM**) + refinamiento *zero-shot* con **MobileCLIP-S0** en Web Workers.
  - **Motor ligero alternativo:** Cambia cuando quieras a **MediaPipe** (EfficientDet-Lite2 + EfficientNet-Lite2).
  - **Solo Cajas y Arrastrar para seleccionar:** Toca cualquier caja detectada, congela la imagen, dibuja tu propia caja sobre cualquier objeto o usa **Identificar centro (CLIP)**.
  - **Contextos / Habitaciones:** Filtra el vocabulario de MobileCLIP (321 palabras) según el entorno (`Todos`, `Escritorio y tech`, `Barbería y belleza`, `Cocina y comida`, `Hogar y herramientas`, `Personal`, `Exterior`).
  - **Subir foto:** Detecta y guarda objetos desde cualquier imagen de tu galería.

- **Colección visual personal (`Mis Palabras`)**
  - **Tarjetas visuales + Lista compacta:** Tarjetas cómodas para el pulgar con tu foto recortada, palabra en inglés, IPA, traducción al español, nivel de dominio y botón de audio en un toque.
  - **Organización completa:** Búsqueda en inglés/español, chips de filtro por estado (*Para hoy*, *Nuevas*, *Aprendiendo*, *Repaso*, *Dominadas*), filtro por categoría, detección automática de duplicados, alta manual y **exportación a CSV**.
  - **Práctica enfocada:** Selecciona palabras específicas para repasarlas al instante.

- **Estudio de práctica lúdico (`Practicar`)**
  - **Tarjetas 3D (Flashcards):** Alterna entre `Foto/ES → EN` y `EN → ES`, escucha pistas de audio y califica tu recuerdo (*Otra vez*, *Difícil*, *Bien*, *Fácil*) con algoritmo **SM-2 de repaso espaciado**.
  - **Quiz de 4 opciones:** Identifica objetos a partir de tus fotos con feedback visual instantáneo y pista opcional en español.
  - **Dictado (Escucha y escribe):** Practica oído y ortografía con acentos **US / UK** y velocidad **lenta (0.75×)**.
  - **Racha diaria real (`🔥`):** Seguimiento persistente de días consecutivos con calendario visual de los últimos 7 días y récord personal.

- **Diseño mobile-first y personalizable**
  - Botones grandes pensados para una sola mano (`≥ 44–48px`), navegación inferior móvil y *bottom sheets* deslizables.
  - **Tema Claro / Oscuro / Automático** según el sistema e interfaz completa en español.
  - **PWA instalable** con caché offline mediante Workbox.

### Retos Técnicos Resueltos

- **Pipeline IA local en dos etapas sin servidor:** Ejecuta `YOLOv8s-OIV7` (601 clases) y clasificación *zero-shot* con `MobileCLIP-S0` directo en el navegador usando **WebGPU** con respaldo automático a **WASM** — cero costos de backend y privacidad total.
- **UI fluida a 60 fps con Web Workers:** Toda la inferencia de tensores ONNX corre fuera del hilo principal en Web Workers dedicados, combinada con un rastreador multiframe (`detectionTracker.ts`) para estabilizar las cajas en vivo.
- **Compatibilidad de cámara en navegadores:** Renderiza la vista previa mediante espejo en Canvas 2D con diagnóstico automático de pantallas verdes en Chromium, además de respaldo inmediato con subida de fotos.
- **Almacenamiento offline y repaso espaciado:** Guarda fotos recortadas y vocabulario en **IndexedDB (Dexie)**, calcula intervalos con el algoritmo **SM-2** y cachea activos y modelos con Workbox PWA.
- **Ergonomía *mobile-first*:** Controles diseñados para el pulgar (`≥ 44–48px`), obturador estilo cámara nativa, *bottom sheets* para una sola mano, tema Claro/Oscuro/Auto sin parpadeo y racha diaria real.

### Ejecución en local

```bash
# 1. Clonar el repositorio
git clone https://github.com/ibra-velas/LensWords.git
cd LensWords

# 2. Instalar dependencias
npm install

# 3. Iniciar servidor de desarrollo
npm run dev
```

Abre `http://localhost:5173` en tu navegador.

> **Nota para probar en celular con cámara en vivo:** Chrome y Safari móviles exigen **HTTPS** (o `localhost`) para habilitar la cámara. Para probar la cámara real en tu celular puedes usar directamente la app publicada en https://ibra-velas.github.io/LensWords/, usar *Port Forwarding* por USB en Android (`chrome://inspect/#devices`), o levantar un túnel HTTPS temporal hacia `http://localhost:5173`.

### Versiones / Hitos destacados

- **`v1-pre-ui-redesign`** — Pipeline de visión WebGPU YOLOv8s-OIV7 + MobileCLIP-S0, modo Solo Cajas, Arrastrar para seleccionar, paquete Barbería y modos de práctica.
- **`v2-ui-redesign`** — Rediseño integral *mobile-first* en español, sistema de color semántico de 5 colores, tema Claro/Oscuro/Auto, ergonomía para pulgar y racha diaria real.

### Licencia y Modelos de IA de Terceros

LensWords se distribuye bajo la licencia **[GNU AGPL-3.0](./LICENSE)**. Los modelos preentrenados de terceros conservan sus licencias originales (`YOLOv8s-OIV7` bajo **AGPL-3.0** de Ultralytics, `MobileCLIP-S0` bajo **Apple AMLR — solo uso educativo / no comercial**, y `MediaPipe` bajo **Apache-2.0** de Google).

---

<div align="center">

### Author / Autor

**Ibrahim Velasquez**  
*Building practical web apps & on-device AI experiences · Construyendo apps web prácticas y experiencias de IA local*

[![GitHub](https://img.shields.io/badge/GitHub-ibra--velas-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/ibra-velas)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Ibrahim_Velasquez-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/ibrahim-velasquez/)
[![Live Demo](https://img.shields.io/badge/Try_LensWords-Live-16A34A?style=for-the-badge&logo=googlechrome&logoColor=white)](https://ibra-velas.github.io/LensWords/)

<sub>If you found LensWords useful or inspiring, feel free to star the repo or connect!</sub>

</div>
