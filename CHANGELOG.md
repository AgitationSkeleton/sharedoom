# Changelog

## v1.0.1

### Multiplayer
- Your own moves show at once online, as they do for the host: the game runs your moves the host has not confirmed yet on your own player for each frame (movement only, never pickups or switches), so walking, running and turning no longer wait for the round trip.
- Smoother online play for players who are not the host: the host's tics play on a steady clock with a small jitter buffer that adjusts itself, and the camera's smoothing follows that clock instead of jumping once per tic.
- The host keeps a small cushion of each player's moves and shrinks it slowly, instead of merging moves often.
- When the host leaves, the player who joined next becomes the host and the game goes on. The room closes only when everyone has left.
- A host who closes the page leaves at once; a host whose connection drops mid-game is replaced within a few seconds, so rooms no longer linger in the list.
- CTF: the bases use every deathmatch start of a map, not just the first 10, so symmetric maps get symmetric bases (LIMEWAR's Too Far). LIMEWAR's Dwayne Go! has its bases the other way round, to match its colours.
- CTF: the status bar shows your keys as usual; a carried flag shows as its skull key in that colour's box.
- Team games: the blue team's face background is blue (it was Doom's indigo), and the team scores at the top right are always in the teams' colours.
- PWAD maps show their own titles on the automap (from the WAD's UMAPINFO or MAPINFO), so LIMEWAR's maps are no longer named after FreeDM's.
- Chocolate server list: each server is asked once per refresh, and not again within a few seconds; a server listed both by name and by address no longer shows "No answer".

### Interface
- High Scores: one compact line a score, with its rank and the game's status bar face.
- In a room, the address bar shows the room's link, so the address itself can be shared.
- Touch: Move the controls hides the menu so the controls can be dragged; the respawn button works (it often ignored taps), and dying closes the weapon picker.
- The screen melt between games is lighter on phones.
- Turning with a touch stick or a gamepad is drawn smoothly between game tics (it moved in 35 steps a second).

## v1.0.0

The first public release. Play in the browser at https://doom.viosarcade.xyz, or install one of the apps below.

### Play
- Crispy Doom 7.2 as WebAssembly, filling the window at any aspect ratio (or original 4:3).
- Bundled: Doom Shareware, Freedoom: Phase 1 and 2, FreeDM, and LIMEWAR by Vio.
- Add your own IWADs (Doom, Doom II, TNT, Plutonia, Chex Quest). They never leave your device.
- FreeDM and LIMEWAR skirmish: deathmatch against 3 bots, 25 frags or 10 minutes, Deathmatch 3.0 rules.
- Randomizer with PsyDoomX's rules: monsters and items rolled from a seed, monster traits, random sky, music and starting weapon.
- Ultra Nightmare: Nightmare with no saves; dying restarts the game. Players' deaths stay on the map as dead marines with their names.
- Save and load: 8 pages of 8 slots per game.
- Screensaver: random levels watched from a bot.
- Music: OPL3, OPL2, OPL3 with DMXOPL3, or General MIDI.

### High Scores
- Levels (time, par, kills, items, secrets), Ultra Nightmare finishes, and deathmatch wins, losses and K:D.
- Weekly or all time, per game, with a search.

### Multiplayer
- Online rooms with 6-character codes and links; public, password or invite-only.
- Up to 4 players, people and bots mixed, with drop-in, lobby chat and in-game chat.
- Co-op, Deathmatch, AltDeath, Team DM (up to 4 teams) and CTF (floating red and blue skull flags).
- Mutators: item or full randomizer, Rocket arena, Super shotguns, Slappers only.
- Bots from Doom 64 Splitscreen, 4 skill levels; they play teams and CTF.
- Splitscreen for 2 to 4 players, each view with its own status bar, automap and scoreboard. Splitscreen players can join online rooms together.
- F1 scoreboard over the running game.
- Chocolate Doom servers (Chocolate Doom, Crispy Doom, Woof and others) through a WebSocket-to-UDP relay.

### Add-ons
- WADs workshop: curated add-ons, idgames search, subscriptions and your own files.

### Look
- CRT filter: scanlines, curvature, mask and glow.
- Green (GBA) blood.
- Doom 1 look: Freedoom with Doom Shareware's sprites, sounds, menus and music.
- Menus drawn from the game's own graphics.

### Controls
- Rebindable keyboard and mouse.
- Touch controls from Doom Classic for iOS: three schemes, layout editor, tilt.
- Gamepads with the PsyDoomX layout, up to 4 for splitscreen; Nintendo-style pads follow their labels.
- Settings import and export, to a file or the clipboard.

### Security
- Online server: limits on wrong room passwords, kicks ban the address, caps on connections waiting to join, stricter checks on every message and WAD name.
- Chocolate Doom relay: no master-server registration through it, strict WebSocket frames, per-address limits (an IPv6 /64 counts as one), backpressure and timeouts.
- Client and apps: plain WAD file names, number-only game arguments, zip and WAD size limits, server overrides only on local pages, links and permissions locked down in the desktop app.

### Files
- Windows: installer (`-win-x64.exe`) and portable zip (`-win-x64.zip`).
- macOS: `-mac-universal.dmg`. Linux: `-linux-x86_64.AppImage` and `-linux-amd64.deb`.
- Android: `-android.apk`.
