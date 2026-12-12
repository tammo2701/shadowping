# ShadowPing - GPS Tag Game

A free GPS tag game for Android and Web. Play with friends in real time: chase the runner as a hunter or escape the hunt.

## 🌐 Live Demo
- **Web**: https://shadowping.twils.de
- **Cloudflare Workers** with WebSocket real-time updates

## 📱 Apps
- **iOS App**: Available on App Store (or install via shadowping.twils.de)
- **Android App**: Available on Google Play (or install via shadowping.twils.de)

## 🏗️ Architecture

This project consists of three repositories:

### 1. Web App (`/shadow`)
- **Framework**: React 18 + Vite
- **Hosting**: Cloudflare Workers (real-time WebSocket support)
- **Mapping**: MapLibre GL for GPS-based maps
- **Backend**: Supabase (Auth + PostgreSQL + Realtime)
- **Styling**: Tailwind CSS 3

### 2. iOS App (`/shadowios`)
- **Language**: Swift 5.9 + SwiftUI
- **WebView**: WKWebView with native bridges
- **Notifications**: UserNotifications framework
- **Location**: CoreLocation with background mode support

### 3. Android App (`/shadowapp`)
- **Language**: Kotlin + Jetpack Compose
- **WebView**: WebView with AndroidBridge interface
- **Notifications**: Firebase/Compat Notification support
- **Location**: FusedLocationProviderClient

## 🚀 Quick Start (Web)

```bash
# Install dependencies
npm install

# Development mode
npm run dev

# Build for production
npm run build

# Preview build
npm run preview
```

## 🔧 Configuration

### Environment Variables
Copy `.env.example` to `.env` and fill in your Supabase credentials:

```bash
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your_anon_key
```

### Cloudflare Workers
1. Install Cloudflare CLI: `npm install -g wrangler`
2. Login: `wrangler login`
3. Deploy: `wrangler publish`

## 🛠️ Development

### Git Workflow
- This repo uses **source-first** git workflow
- `dist/` is gitignored - build artifacts are not committed
- Run `npm run build` locally, then deploy to Cloudflare Workers
- Source code in `src/` is what contributors see

### Adding Features
1. Modify `src/` files as needed
2. Update translations in `src/lib/i18n.jsx`
3. Run `npm run build` to generate new `dist/`
4. Deploy to Cloudflare Workers with `wrangler publish`

## 📦 Available Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start Vite dev server |
| `npm run build` | Build for production |
| `npm run preview` | Preview production build |

## 🌍 Supported Languages
- **German** (`de`) - Primary language
- **English** (`en`) - Auto-detected from device language

## 📄 License
MIT License - see LICENSE file for details.