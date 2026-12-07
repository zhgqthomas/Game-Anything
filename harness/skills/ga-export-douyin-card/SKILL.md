---
name: ga-export-douyin-card
description: Adapt and publish a Game-Anything mini-game to Douyin Interest Card (抖音兴趣卡) using `ga export douyin-card` and `@open-dy/interest-card-cli`. Use for compliance preflight, bridging pure `ga-kernel.js` + `rules.js` into Taro `opencard/` feed cards, landing pages, NestJS `ALL /api/dy_card/data`, verification, mobile preview, and submission. Not for GameHub catalogue publishing, local store packs (`ga pack`), or building new Game-Anything mechanics from scratch.
---

# Export a Game-Anything Package to Douyin Interest Card

Douyin Interest Cards forbid `web-view`, `iframe`, and browser DOM APIs (`document.*`). They ship as a paired **Taro + React + NestJS** project managed by `@open-dy/interest-card-cli`:
1. **Interest Card (`opencard/` + `feed/feed-card.json`)**: A fixed-size (~343 × 436) Lynx widget rendered inside Douyin Feed.
2. **Landing Page (`src/` + `server/`)**: A full-screen Taro page with a shared NestJS server exposing `ALL /api/dy_card/data`.

Game-Anything's pure deterministic rules (`game/ga-kernel.js`, `game/rules.js`, `game/i18n/zh-CN.json`, `design/knowledge.json`) run with zero DOM dependencies and bridge directly into both surfaces.

## Step 1: Install and authenticate `@open-dy/interest-card-cli`

Requires Node.js >= 22.

```sh
npx -y --registry https://registry.npmjs.org/ --@open-dy:registry=https://registry.npmjs.org/ @open-dy/interest-card-cli@beta install --skip-login --json
interest-card-cli login --json
```

- When `login` returns `status: "awaiting_authorization"`, send `data.userMessage` verbatim to the creator so they can authorize in Douyin Creator Center (`https://creator.douyin.com/...`).
- Read the installed entry skill at `data.entrySkill` (typically `~/.agents/skills/douyin-interest-card-cli/SKILL.md`) and follow its latest rules. Always run `interest-card-cli upgrade --check --json` at the start of a session.
- Always pass `--caller-agent=<agent>` on `create`, `pull`, and `push`.

## Step 2: Create or pull a card workspace (outside the game package)

Keep the pulled `.dycard/` project outside any shipped Game-Anything package (e.g., under `.ga-tmp/douyin-cards/<game-id>` or an external directory) so it never pollutes `package-layout.json`.

```sh
interest-card-cli create --blank --caller-agent=cursor --json
interest-card-cli pull <projectId> .ga-tmp/douyin-cards/<game-id> --caller-agent=cursor --json
cd .ga-tmp/douyin-cards/<game-id>
interest-card-cli rename --name "<中文标题>" --json
```

Read the project-local skills installed during `pull` (`douyin-interest-card-generate`, `douyin-interest-card-design`, `douyin-interest-card-capability`, `douyin-interest-card-browser`).

## Step 3: Run preflight and generate the pure rules bridge

From the Game-Anything workspace root:

```sh
npx ga export douyin-card <game-dir> --into .ga-tmp/douyin-cards/<game-id> --json
```

(If `node_modules` is not installed in the Game-Anything workspace, run `node harness/cli/lib/export-douyin-card.mjs <game-dir> --into .ga-tmp/douyin-cards/<game-id> --json`.)

This command:
- Checks Douyin restricted categories (medical, finance, legal, gambling, military, K12, social UGC, superstition) and engine compatibility (`plain`, `realtime`, `scene`, `3d`, `godot`, `unity`). Stop and adjust theme if a restricted category applies.
- Injects zero-DOM `ga-game.js` + `ga-game.d.ts` into `opencard/src/lib/` and `src/lib/`, exporting `createGaSession(seed)`, `t(key, vars)`, `GA_META`, `GA_I18N`, `GA_KNOWLEDGE`, and `GA_LEVELS`.
- Writes `server/src/card-data/ga-meta.ts` and `douyin-card-manifest.json` with Douyin-compliant Chinese metadata candidates (`appName`, `summary`, `feedHeader`, `searchAlias`, `searchTag`).
- Stages a 16:9 key art image (if available in `store/`) into `upload-assets/` for platform upload.
- Never modifies protected template scripts (`scripts/*`, `server/scripts/*`, `.dycard/*`).

## Step 4: Split gameplay cleanly across Feed Card and Landing Page

Write `DESIGN.md` first (including visual direction, hero visual, composition, and asset inventory), then implement both parts together:

### Feed Card (`opencard/src/` + `feed/feed-card.json`)
- **Interaction**: Discrete tap only (`onClick` / `onTap` / `onTouchStart` / `onTouchEnd`). Never add `onTouchMove`, drag/swipe handlers, vertical scrolling (`overflow-y: auto/scroll`, `ScrollView`), `@media`, Tailwind classes, or `app.ts`/`useLaunch`.
- **Gameplay scope**: Call `createGaSession(seed)` from `@/lib/ga-game` to deliver an immediate 1-to-3-tap playable round on first paint with instant knowledge feedback. Let the host bottom button (`feed/feed-card.json`) route players to the landing page for the full shift/campaign.
- **Shell & media**: Update `feed/feed-card.json` (`RecommendReasonPrefix` + `RecommendReasonSuffix`, 4–10 chars total, `PlanName`, `CardBackgroundUrl`, `BgMusicUrl`, `BgmConfig`). Do not build an in-card audio player. Upload 16:9 background art via the platform upload flow and delete `upload-assets/` before final push.

### Landing Page (`src/` + `server/`)
- **Gameplay scope**: Use the same `createGaSession(seed)` from `@/lib/ga-game` for the complete game loop, difficulty tiers, knowledge recap, restart, and share flow.
- **2D Canvas games (`plain` / `realtime` / `scene`)**: Use Taro `<Canvas type="2d">` with `Taro.createSelectorQuery()` (prefer template `src/lib/canvas-game.ts`), one-screen layout, `useDidHide`/`useDidShow` render pause/resume, and on-screen buttons >= 44px for directional/action input.
- **3D WebGL games (`3d`)**: Replace browser Three.js with `@open-dy/threejs` installed via `interest-card-cli deps add @open-dy/threejs@latest` (both root and `--target opencard`), using `<Canvas type="webgl">` mounted on the first frame.
- **Server (`server/`)**: Implement `ALL /api/dy_card/data` in a dedicated card-data module returning `{ success: true, data: JSON.stringify(cardData) }` matching `opencard/card-data/types.ts`.

## Step 5: Sync, verify, visually inspect, preview, and publish

Never run `pnpm dev`, `pnpm install`, or `pnpm verify` locally. Use `interest-card-cli` exclusively:

```sh
interest-card-cli push --message "<16字以内中文摘要>" --caller-agent=cursor --json
interest-card-cli verify --json
interest-card-cli browser open --shot card
interest-card-cli browser shot --area face --name face
interest-card-cli browser open --page landing --shot landing
interest-card-cli browser read console --level error
interest-card-cli browser close
interest-card-cli preview --json
```

1. Inspect every captured PNG (`card`, `face`, `landing`, and post-action states) and fix layout/contrast/runtime errors before sharing links.
2. Share the `preview` QR PNG (`data.qrImagePath`) and expiry time (`data.expiresAtText`) for mobile testing in Douyin App.
3. Fill basic info (name, icon, summary, pure-Chinese `searchAlias` and `searchTag`), run `interest-card-cli publish check --json`, and only run `interest-card-cli publish submit` after explicit creator confirmation of the version, title, and summary.
