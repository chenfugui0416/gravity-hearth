# Gravity Hearth — Interactive Holiday Virtual Fireplace

An interactive holiday virtual fireplace web app inspired by the official Google Antigravity blog walkthrough (*Build a holiday virtual fireplace with Antigravity Apps*), built for **Antigravity Apps (`.cloud.run`)**, **Google Cloud Run**, and **living-room TV casting**.

## Highlights

- **Lightweight Nano Banana WebP Art (`225 KB` total)**: Painterly stone-and-timber winter cabin hearth (`cabin-scene.webp`) with pixel-clean transparent cutouts for the firebox arch and 9 window panes, plus 3 separate split-firewood log sprites (`log-1.webp`, `log-2.webp`, `log-3.webp`).
- **Real-Time HTML5 Canvas Physics**:
  - **Antigravity Dial**: `1.0g Classic`, `0.16g Lunar`, `0.0g Weightless` (floating logs orbiting in golden embers), `-0.3g Reverse` (snow rising upward outside the window), plus a continuous slider and keyboard shortcuts `1–4`.
  - **Interactive Scene**: Drag or click inside the firebox to stir logs & burst sparks; click candles to blow out/relight; click window to toggle blizzard snowfall; click the cocoa mug, holiday stockings, storybook, or plaid armchair.
- **100% Procedural Web Audio API Soundscape**: Real-time synthesized hearth rumble, flame draft, continuous fine crackle, wood pops, winter wind, and subtle zero-gravity harmonic shimmer — zero external audio files.
- **TV Kiosk Mode & Google Cast Receiver**:
  - Instant free Chrome Tab Casting via `?tv=1` (hides controls & cursor, activates Screen Wake Lock API).
  - Full Google Cast Custom Web Receiver at `/receiver.html` (`disableIdleTimeout: true`) with browser/Android remote controls (`CAST_APP_ID`).
- **Zero-Dependency Node.js Server**: Listens on `0.0.0.0:${PORT:-8080}` — ready for Antigravity Apps Starter Tier (`--no-build`), standard Cloud Run (`gcloud run deploy --source .`), or local run.

## Local Run

```bash
cd "/Users/wind/Desktop/Github 项目/gravity-hearth"
node server.js
# Open http://127.0.0.1:8080
# TV Kiosk Mode: http://127.0.0.1:8080/?tv=1&g=0.0
# Cast Receiver preview: http://127.0.0.1:8080/receiver.html
```

## Deploy to Antigravity Apps (`.cloud.run` Starter Tier)

1. Push this repository to GitHub (or attach the folder as a Resource in a Remote Agents project).
2. Switch **Google Antigravity App** from **This Computer** to **Remote** (or open `https://antigravity.google.com` / run `agy --remote-agent`).
3. Connect **Google Cloud: Antigravity Apps** with the same personal Google AI Pro / Ultra account.
4. Ask Antigravity to deploy this repository to Google Cloud Starter Tier and map a custom `.cloud.run` domain.

## Deploy to Standard Google Cloud Run

```bash
gcloud run deploy gravity-hearth \
  --source . \
  --region us-central1 \
  --allow-unauthenticated
```
