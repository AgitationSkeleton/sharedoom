<p align="center">
  <img src="docs/media/sharedoom-title@2x.png" alt="ShareDoom" width="680">
</p>

<p align="center">Crispy Doom in the browser, for one to four players.</p>

<p align="center"><a href="https://doom.viosarcade.xyz"><b>Play at doom.viosarcade.xyz</b></a> · <a href="../../releases/latest">Downloads</a></p>

ShareDoom runs Crispy Doom 7.2 as WebAssembly, with its own Doom-styled menus around it.
It has splitscreen for up to 4 players, online rooms with join codes, bots, team modes,
a randomizer, online high scores, a WAD workshop, and play on Chocolate Doom servers. It
installs on PC and Android and plays offline.

![Freedoom: Phase 2, MAP04](docs/media/play-freedoom2.png)

## Play

- **Bundled:** Doom Shareware, Freedoom: Phase 1 and 2, FreeDM, and LIMEWAR by Vio.
- **Your own IWADs:** add Doom, Doom II, TNT, Plutonia or Chex Quest under WADs > My WADs.
  They stay in the browser and are never uploaded.
- **Skirmish:** FreeDM and LIMEWAR from Singleplayer are deathmatch against 3 bots, to 25
  frags or 10 minutes, with Deathmatch 3.0 rules (weapons stay, items respawn). The maps loop.
  Each game's Deathmatch entry plays its own levels the same way, starting from the episode you
  pick (for Doom II also No Rest for the Living and the Master Levels).
- **Randomizer:** Singleplayer > Randomizer, with PsyDoomX's rules. Every placed monster and
  item can become another; keys, teleport destinations and the Icon of Sin stay. Some monsters
  get a trait (nightmare, drawn with PSX Doom's subtractive blend as in PsyDoom; spectre; or
  translucent), the sky and music are rolled, and each level starts with a random weapon. A
  seed (typed or random) gives the same layout every time. Doom 1 games can add Doom II's
  monsters and items to the pool, with art and sounds from your Doom II, Plutonia or TNT, else
  Freedoom 2.
- **Ultra Nightmare:** a sixth skill. Nightmare with no saves, and dying restarts the game
  from its first map. Players' deaths stay on the map as dead marines, with their names.
- **Saves:** 8 pages of 8 slots per game. Load Game is under Singleplayer.
- **Screensaver:** from the main menu, random levels watched from a bot's view. FreeDM and
  LIMEWAR play as four-bot deathmatch.
- **Music:** OPL3 (default), OPL2, OPL3 with the DMXOPL3 bank, or General MIDI.

<p>
  <img src="docs/media/menu-main.png" width="49%" alt="Main menu">
  <img src="docs/media/menu-singleplayer.png" width="49%" alt="Singleplayer">
</p>
<p>
  <img src="docs/media/saves.png" width="49%" alt="Load Game">
  <img src="docs/media/skirmish-freedm.png" width="49%" alt="FreeDM skirmish against bots">
</p>

## High Scores

Main menu > High Scores lists finished levels with time, par and kill, item and secret
percentages; Ultra Nightmare finishes in their own table; and deathmatch wins, losses and
K:D from skirmishes and online rooms. Weekly or all time, one game or all, with a search.

Scores come from single-player games of the IWADs (no PWADs) and deathmatch, under your
player name. Randomizer runs, splitscreen, team games, Chocolate Doom games and games with
cheats, saves or loads don't count.

![High Scores](docs/media/high-scores.png)

## Multiplayer

- **Online rooms:** host a game and share its 6-character code or link. Rooms can be
  public, password-protected or invite-only. Up to 4 players, people and bots mixed;
  players can drop in mid-game. The lobby has chat, a map preview and the game rules.
  Find game lists the public rooms.
- **Bots:** fill free slots in skirmish, splitscreen and online games, at 4 skill levels.
- **Team DM and CTF:** up to four teams (two in CTF), in team colors. CTF flags are floating
  red and blue demon skulls, with bases at the map's deathmatch starts farthest apart.
- **Mutators:** a randomizer (items only, or items, monsters and scenery) and a loadout
  (Rocket arena, Super shotguns or Slappers only).
- **Splitscreen:** 2 to 4 players on one screen, each with keyboard and mouse, a gamepad or
  touch, and each view with its own status bar, automap and scoreboard. Splitscreen players can also
  join an online room together. On a phone or tablet every player can play by touch, each with
  their own controls in their own view; with two, **Facing** turns player 2's view and controls
  around so the two can sit across from each other with the phone lying flat between them, and
  **Orientation: Portrait** holds the phone upright with a player at each end.
- **Scoreboard:** F1 shows frags or co-op tallies over the running game.
- **Chocolate Doom servers:** play on public Chocolate Doom, Crispy Doom, Woof and other
  servers that speak the Chocolate Doom protocol. Browsers can't send UDP, so the packets
  go through a small relay (`relay/`, running at chocorelay.viosarcade.xyz). The game logic
  stays vanilla there (no room rules, no Xbox levels).
- **WADs in rooms:** if a room uses a commercial IWAD, every player needs the same file.
  Add-ons from outside the curated list come from the host and are deleted when you leave.

<p>
  <img src="docs/media/lobby.png" width="49%" alt="Online lobby">
  <img src="docs/media/find-game.png" width="49%" alt="Find game">
</p>
<p>
  <img src="docs/media/splitscreen-4p.png" width="49%" alt="4-player splitscreen">
  <img src="docs/media/scoreboard.png" width="49%" alt="Scoreboard over a FreeDM skirmish">
</p>
<p>
  <img src="docs/media/chocolate-servers.png" width="49%" alt="Chocolate Doom servers">
</p>

## Add-ons

The WADs screen works like a workshop:

- **Curated:** add-ons whose terms allow sharing, such as Back to Saturn X, SIGIL and SIGIL II,
  Doom the Way id Did, Plutonia 2, H2H-Xmas, Green War and the DWANGO packs.
- **idgames:** search the idgames archive's Doom and Doom II levels and its themes folders.
- **Subscribed:** what you've subscribed to. Subscribing downloads a WAD once and keeps it.
- **My WADs:** IWADs and PWADs you added from your own files.

Downloaded WADs stay in the browser.

- **The Xbox levels:** E1M10 Sewers (Doom and the shareware) and MAP33 Betray (Doom II), through
  their secret exits in E1M1 and MAP02 or from a room's map list, fetched from ClassicDOOM.com
  on their own. On the shareware, Sewers' episode 3 art comes from Freedoom: Phase 1.
  Game > Enable Xbox Levels turns them off; deathmatch never goes on to them.
- **Wad of the Day:** Singleplayer > Wad of the Day plays today's megawad from Simon Howard's
  [automatic SLIGE megawad](https://soulsphere.org/hacks/slige/) (public domain), fetched fresh
  each time: 32 new Doom II levels every day, with the Randomizer too. It is never saved.
- **No Rest for the Living and the Master Levels:** add your own nerve.wad or Master Levels WADs
  and they play as Doom II episodes. They are never sent to other players.

![WADs](docs/media/wads.png)

## Look

- **CRT filter:** scanlines, curvature, aperture or slot mask, and glow, in one WebGL pass.
- **Green (GBA) blood:** a blood color option matched to GBA Doom's sprites.
- **Doom 1 look:** plays Freedoom with Doom Shareware's sprites, sounds, menus and music.
  It's built at load time from the unmodified doom1.wad.
- **Themes:** the menus are drawn from the game's own fonts and graphics (Doom, Freedoom or
  FreeDM), and follow the game you play.

Settings can be saved to a file or the clipboard and loaded back: Options > Import/Export.

<p>
  <img src="docs/media/crt.webp" width="49%" alt="CRT filter">
  <img src="docs/media/menu-video-crt.png" width="49%" alt="Video options">
</p>

## Install

- **Web:** Options > App > Install on this device (Chrome, Edge), or your browser's
  Install / Add to Home Screen. On iPhone and iPad: Safari, Share, Add to Home Screen.
  Once installed it plays offline.
- **Windows, macOS, Linux:** the desktop app from the [releases page](../../releases/latest).
  The Windows installer and the AppImage update themselves.
  On Linux, in a Wayland session the app runs on XWayland, where mouse look works (it restarts
  itself with `--ozone-platform=x11`); `SHAREDOOM_WAYLAND=1` keeps native Wayland. If the mouse still
  escapes the window, run it in gamescope: `gamescope -f --force-grab-cursor -- ./ShareDoom-*.AppImage`.
- **Android:** the APK from the releases page. The app tells you when a new version is out.
- **Windows XP, Vista, 7 and 8:** the Windows XP edition from the releases page, which runs
  ShareDoom in [Supermium](https://github.com/win32ss/supermium) (a separate download; its README explains).

<p>
  <img src="docs/media/play-phone.png" width="49%" alt="Touch controls on a phone">
  <img src="docs/media/lobby-phone.png" width="49%" alt="Lobby on a phone">
</p>

## Controls

All bindings can be changed in Options > Controls.

- **Keyboard and mouse:** WASD to move, mouse or arrow keys to turn, Ctrl or left click to
  fire, E, Space or right click to use, Shift to run, 1-8 or Q/R to pick weapons, Tab for the
  automap, F1 for the scoreboard, Esc to pause. Mouse look is optional.
- **Touch:** the three schemes from Doom Classic for iOS (single thumbpad, dual thumbpad,
  direction wheel), with its stick behavior, auto-use and weapon picker. The layout can be
  edited, and tilt can move or turn. A fourth, Modern (our own), plays like today's mobile
  shooters: a move stick where the left thumb lands, swipe to look on the right, fire that
  looks while dragged, and a use button.
- **Keyboard, mouse and gamepads on phones:** a USB or Bluetooth keyboard and mouse play as on
  a computer (keys at any time; a mouse click takes the mouse, where the browser allows it, and
  hides the touch controls until the next touch). USB and Bluetooth gamepads work in the
  browser and in the Android app.
- **Gamepad:** the PsyDoomX layout. Sticks move and turn, RT fires, A, X or R3 use, LT is use
  and run, L3 toggles always run, LB/RB and Y/B cycle weapons, the D-pad picks weapon pairs,
  Back opens the automap, Start pauses. Nintendo-style pads follow their button labels
  (Options > Controls > Gamepad > Layout). In menus, A confirms and B goes back.

## Building

You need [emsdk](https://emscripten.org/docs/getting_started/downloads.html) (7.0.3,
as in CI), CMake, Ninja and Python 3.13 or later.

```
powershell -ExecutionPolicy Bypass -File tools/build_engine.ps1   # dist/engine/ (EMSDK points at emsdk)
sh tools/build_engine.sh Release                                  # the same on Linux/macOS, emsdk_env.sh sourced
python tools/devserve.py 8780                                     # http://localhost:8780, no caching
python tools/build_site.py                                        # build/site/: what Pages and the apps ship
```

- **Desktop app** (Electron): `client/`, see [client/README.md](client/README.md).
- **Android app** (Capacitor): `mobile/`, see [mobile/README.md](mobile/README.md).
- **Online server** (Cloudflare Worker): `server/`, see [server/README.md](server/README.md).
- **Chocolate Doom relay** (Node, no packages): `relay/`, see [relay/README.md](relay/README.md).
- **Releases:** pushing a `v*` tag builds every app and publishes a release
  (`.github/workflows/app.yml`).
- **Tests:** headless browser checks in `tools/verify/` (Playwright).

This repository is a fork of [fabiangreffrath/crispy-doom](https://github.com/fabiangreffrath/crispy-doom)
with its own layout: the engine is under `engine/`, the web shell under `src/`.

## Credits and licenses

ShareDoom is made by Vio and licensed under the GNU GPL version 3. The engine code from
Crispy Doom and Chocolate Doom is GPL version 2 or later.

- **Crispy Doom** by Fabian Greffrath and contributors.
- **Chocolate Doom** by Simon Howard and contributors.
- **Doom** source code by id Software. Doom Shareware (doom1.wad) is © id Software and is
  included unmodified, as its license allows.
- **doom-wasm** by Cloudflare: the starting point for the Emscripten port and WebSocket netcode.
- **Freedoom and FreeDM** by the Freedoom project, BSD license.
- **LIMEWAR** by Vio. Music: remixes and covers by SilentZorah (ZoraSoft.net).
- **Bots, team deathmatch, CTF and mutators** from Doom 64 Splitscreen by Vio (GPL 3).
- **Randomizer** from PsyDoomX by Vio. Its nightmare look (PSX Doom's subtractive blend) from
  PsyDoom by BodbDearg (Darragh Coy), built on PSXDOOM-RE by Erick194 (Erick Vásquez García)
  (GPL 3).
- **Touch controls** after Doom Classic for iOS by id Software.
- **DMXOPL3** by sneakernets (MIT).
- **SpessaSynth** by Spessasus (Apache 2.0) and **TimGM6mb** by Tim Brechbill (GPL 2).
- **Nuked OPL3** by Alexey Khokholov.
- **country-flag-icons** by catamphetamine (MIT).
