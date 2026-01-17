# 🎙️ P2P Audio Call

Real-time 1:1 audio calls using WebRTC with network resilience.

## Features

- **High-quality audio** (48kHz, Opus codec)
- **Network resilience** (ICE restart, adaptive bitrate)
- **Auto-reconnect** on connection drops
- **Live audio visualization**

## Quick Start (Local)

```bash
# Install dependencies
cd server && npm install && cd ..

# Start signaling server
npm start

# Open client/index.html in two browser tabs
# Join the same room to start a call
```

## Deploy

### Signaling Server → Render (Free)

1. Push to GitHub
2. Go to [render.com](https://render.com) → New → Blueprint
3. Connect your repo → It auto-detects `render.yaml`
4. Deploy!

### Client → Vercel/Netlify (Free)

1. After deploying signaling, copy your Render URL
2. Update `SIGNALING_URL` in `client/main.js`:
   ```javascript
   const SIGNALING_URL = 'wss://your-app.onrender.com';
   ```
3. Deploy `client/` folder to Vercel or Netlify

## Architecture

```
Browser A ◄──── WebSocket ────► Signaling Server ◄──── WebSocket ────► Browser B
    │                                                                      │
    └──────────────────── P2P Audio (WebRTC) ──────────────────────────────┘
```

## Tech Stack

- **Signaling:** Node.js + `ws` (WebSocket)
- **Audio:** WebRTC with Opus codec
- **Client:** Vanilla JS (no build step)
