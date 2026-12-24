# Changelog

## v1.0.19

### New
- **LAN and Bluetooth games**, in the apps: Multiplayer > **LAN** or **Bluetooth**, then Host a game or Find game. The same lobby as online, found on your network or nearby instead of by code; WADs the host added still reach everyone. The host's app runs the room, so it closes when the host leaves.
- Bluetooth on Windows and Mac: pair the devices first, or keep Bluetooth settings open on the host while others look.
- On the website, LAN and Bluetooth say they need the app, with a link to it.

## v1.0.18

### Online
- **Shots land where you aimed.** The host now puts the other players back where they were on your screen when you fired (lag compensation, like Zandronum's), so a centred super shotgun blast hits fully instead of scraping. A new room rule, **Lag compensation** (On by default), turns it off.
- **Smoother opponents.** Other players no longer jump around or pause when the connection hiccups: they play a steady moment behind instead.
- Your moves and the host's updates go out as soon as they are ready, not at the next screen frame.

## v1.0.17

### Fixes
- The Wad of the Day screen: one short line, "Check back daily for a fresh SLIGE-generated Megawad from soulsphere.org!"

## v1.0.16

### Wad of the Day
- **Singleplayer > Wad of the Day**: today's 32-level megawad from Simon Howard's automatic SLIGE megawad (soulsphere.org, public domain), fetched fresh each time you pick it. Play it, or play it with the Randomizer. It runs on your Doom II, else Freedoom: Phase 2 (with the Doom 1 look if that is on). It is never saved.
- Deathmatch and rooms only on a day whose megawad has deathmatch and co-op starts on every level; SLIGE's usually have co-op starts only.

### Add-ons
- **H2H-Xmas** is in the Curated list: 32 Christmas levels for Doom II, with its own textures, sprites and music.
- The idgames search covers the themes folders too (Christmas, Star Wars, Aliens and more), so H2H-Xmas and others like it can be found.

## v1.0.15

### Xbox levels
- **Game > Enable Xbox Levels** (on by default). Turned off, no game has E1M10 Sewers or MAP33 Betray: E1M1 and MAP02 keep their PC walls, and rooms you host leave them out of the map list. In someone else's room the host's setting applies.
- Deathmatch never goes on to Sewers or Betray: the secret exit in E1M1 or MAP02 leads to E1M2 or MAP03.

### Fixes
- Online co-op and games with bots reach Sewers and Betray through the secret exits, as single player does. Before, the switch led to E1M9 on Doom and back to MAP01 on Doom II.

## v1.0.14

### Fixes
- E1M10 Sewers on the shareware no longer crashes when the red skull pillars come into view. Sewers now brings every Freedoom: Phase 1 picture the shareware lacks, not only its monsters.

## v1.0.13

### Fixes
- Phones and tablets: the game is drawn to fit the screen again. 1.0.12 drew it zoomed into a corner on screens with a pixel ratio above 2 (most phones, iPhones and iPads).

## v1.0.12

### Rooms
- **Start** setting for each room: *Everyone ready* (as before) or *Host's call*, where the host starts whenever they like and the Ready button goes away. Set it when making the room, or in the Game box in the lobby.
- In an online game the pause menu offers **Return to Lobby** (the host: everyone goes back to the room) or **Back to the Room** (a member: you leave the game, the room stays) instead of Quit Game.

### Add-ons
- Every add-on offers its campaign and a **Deathmatch** over its levels; deathmatch WADs list Deathmatch first.
- The **Randomizer** covers add-on episodes too (No Rest for the Living, SIGIL, the Master Levels' orders) and has an Add-ons entry.

### Video
- Options > Video > **Quality**: Auto, Full or Light. Light draws a smaller picture the screen scales up, for computers without a working graphics driver; Auto picks it by itself when the browser draws in software.

### Windows XP, Vista, 7 and 8
- A **Windows XP edition** (ShareDoom-1.0.12-windows-xp.zip): a small launcher that opens ShareDoom in Supermium, a Chromium browser that still runs on old Windows. Supermium is a separate download; the README in the zip explains.

### Fixes
- The Randomizer on the shareware puts Sewers' Cacodemons and Lost Souls (from Freedoom) in its pool on E1M10, and only there.
- Online play checks the game's packets more strictly: a malformed packet is dropped.

## v1.0.11

### Singleplayer
- The Singleplayer menu lists the games themselves (the IWADs) and LIMEWAR, ShareDoom's own deathmatch episode. Every other add-on (curated, subscribed and your own WADs) is in the new Add-ons folder, with the WADs workshop at its foot.

### Fixes
- The Randomizer rolls the same layout for a seed whether or not this device has downloaded Sewers: on the shareware, Sewers' Cacodemon and Lost Soul art no longer joins the pool. Players in a room could otherwise roll different layouts.

## v1.0.10

### The Xbox levels
- Sewers on the shareware draws properly: its episode 3 textures and flats, and its Cacodemons and Lost Souls, come from Freedoom: Phase 1 (the shareware has none of them).
- Rooms start E1M10 Sewers on Sewers itself, with its own music (it was read as "E1M0"). Both Xbox levels have automap previews in rooms, and MAP33 is listed as the other Doom II maps are.
- Level names in the intermission are white, as Doom's own.
- The Xbox levels' downloads no longer show up as add-ons in Singleplayer.

### Singleplayer
- Deathmatch asks which episode to start from: each of Doom's and Freedoom: Phase 1's episodes, and for Doom II, Hell on Earth, No Rest for the Living and the Master Levels.
- No Rest for the Living no longer shows up as an add-on: it is Doom II's episode.

### Online
- Moving online is smoother: when the host's game corrects where your page drew you, the view slides there over a few frames instead of jumping back.

## v1.0.9

### New levels and add-ons
- The Xbox levels: **E1M10 Sewers** in Knee-Deep in the Dead (The Ultimate Doom, Doom and the shareware) and **MAP33 Betray** in Doom II, reached through their secret exits in E1M1 and MAP02 as on the Xbox. They download on their own from ClassicDOOM.com and show in the map lists like any other level.
- **No Rest for the Living:** add nerve.wad (from Doom 3 BFG Edition or the 2024 re-release) and it plays as Doom II's fifth episode, in single player and in rooms. It is never sent to other players: everyone needs their own copy.
- **Master Levels:** add all of them and they become a Doom II episode. Play them through in one of the releases' orders (with TEETH's secret level), or pick one level, which returns you to the menu afterwards. They are never sent to other players.
- Curated: **Back to Saturn X** episodes 1 and 2 (pinned to the top), **SIGIL** and **SIGIL II** (free, and sent to the players who join your room), **Doom the Way id Did**, **Doom 2 the Way id Did**, **Plutonia 2** and American McGee's **id Map01** (deathmatch).

### Online
- Firing online is quicker: your own shot is drawn and heard at once instead of after the round trip to the host.
- On Chocolate Doom servers the game logic stays vanilla: room rules go back to vanilla, barrels don't credit their kills, keys aren't shared, and the Xbox levels aren't loaded.

### Touch
- The turn stick no longer jumps to the Fire button when your thumb lifts for a moment or lands with the fire finger.
- Touch splitscreen for two has an **Orientation** setting: Portrait holds the phone upright with a player at each end and one view above the other; Landscape keeps the views side by side; Auto follows how you hold the phone.

### High scores
- Every level is recorded, MAP02 and MAP03 of Doom II included. A level loaded from a saved game doesn't count, but the levels after it do.
- Scores from Doom, Doom II, TNT and Plutonia show the Doomguy's face instead of Freedoom's.

## v1.0.8

### Online
- Joining a room no longer waits for WADs everyone already has (LIMEWAR, FreeDM, Freedoom, the shareware): only real PWADs are downloaded, also after rejoining or a dropped connection.
- Options from the room: the lobby has an Options button; Back returns to the room. Your name is fixed while you're in a room.
- Bots never make a room full: Find game counts people, with the bots beside them.
- Turning in online games is smooth: your own mouse turn is drawn every frame instead of snapping back each tic.
- Co-op with the Randomizer: no more constant screen melts; players no longer drift out of step after a resync.

### Co-op and teams
- Keys are shared: in co-op a key one player picks up is the whole team's.
- Friendly fire off now covers barrels: a barrel counts as the player who set it off (chains too), so it spares teammates.

### Touch and Android
- Touch splitscreen: every player can take the touch screen, each with a full set of controls in their own view. With two players, Facing turns player 2's view to sit opposite (or Same way).
- Keyboard and mouse work on Android, beside or instead of the touch controls; a mouse click takes over and the next touch brings the controls back.
- The Android app hands gamepad input to the game straight away (Bluetooth and USB pads).
- Messages wrap to fit their box.

### Screensaver
- Watching bots is smooth: the camera is interpolated between tics.

## v1.0.7

### Fixes
- Linux: in a Wayland session the app now starts on XWayland, where mouse look works (1.0.6's native Wayland didn't for players). Set `SHAREDOOM_WAYLAND=1` to keep native Wayland; `--ozone-platform=...` still picks one yourself.
- Credits and other text pages open at the top and scroll with Up/Down, so a gamepad can read them too.

## v1.0.6

### Video
- Damage flash (Options > Video): a slider for how red the screen turns when you're hurt, from none to full, like Zandronum's Bloodied screen brightness. It works in every game, Chocolate Doom servers included.

### Touch
- A new Modern layout: the move stick appears wherever your left thumb lands, swiping the right half turns the view with your finger, and dragging the fire button aims while firing. The iOS layouts are unchanged.
- Tilt move speed and Tilt turn speed no longer reset each other.

### Fixes
- Ultra Nightmare: the ghosts' name tags stay inside the 3D view and are see-through; they no longer smear the status bar.
- Linux: on Wayland, the app now runs natively, so mouse look turns all the way around and the pointer stays in the window. If it still doesn't, run it under gamescope: `gamescope -f --force-grab-cursor -- ./ShareDoom-*.AppImage`.

## v1.0.5

### Touch
- Touch controls default to the dual thumbpad (move on the left, turn on the right); a layout you already chose stays.

## v1.0.4

### Controls
- Touch: the view no longer drifts to one side while you move. With Ramp turn on, the least sideways touch turned you slowly; the turn now starts from zero, past a small dead band.
- Gamepads: a stick axis counts only once it has been seen at rest, so a device that reports itself as a pad (some Android phones list built-in hardware this way) can no longer move the player.

## v1.0.3

### Multiplayer
- Online, players who are not the host no longer see their own body moving inside them (it was drawn where the game, a moment behind your own moves, had you); nor their own carried CTF flag.

## v1.0.2

### Play
- Quick save (F6) and quick load (F9), rebindable; the quick save has its own slot.
- No cheats on Nightmare or Ultra Nightmare: level warp (IDCLEV) and the full map (IDDT) are blocked there too.
- Ultra Nightmare's skill row shows Nightmare's own picture after "Ultra".
- Your own Doom, Doom II, Plutonia and TNT have a Deathmatch skirmish episode, as the bundled games do (their own maps in rotation).
- Menu sounds are as loud as the game's (they were about twice as loud).
- A larger sound mixing buffer, against crackling in busy maps.
- Randomizer: Doom 1 games (Doom Shareware, your Doom, Freedoom: Phase 1) can add Doom II's monsters and items, with art and sounds from your Doom II, Plutonia or TNT, else Freedoom 2; Doom Shareware also gets registered Doom's (cyberdemon, spider mastermind, plasma rifle, BFG). The megasphere and super shotgun work there. Mutators that place them (Items, Full, Super shotguns) do the same online (Freedoom 2's art) and in splitscreen. Nightmare monsters are drawn with PSX Doom's subtractive blend, ported from PsyDoom.

### Multiplayer
- Obituaries: in any game of more than one player, everyone's message line tells who killed whom and how ("Bot 2 was tickled by Player's pea shooter."), in Doom 64 Splitscreen's words for each weapon, monster, telefrag, suicide, crusher and damaging floor. CTF announcements take precedence over obituaries, and both over item pickups and other messages: a lower message no longer replaces a higher one while it shows. Narrow splitscreen views get a short form ("Player killed Bot 2.").

### Interface
- Esc closes the pause menu for good (it could open again at once).
- High Scores name games short: Plutonia, TNT, Freedoom 2...
- Touch: a controls opacity setting and an optional scoreboard button (off by default). After moving the controls from the pause menu, they show and work again when you resume.
- Splitscreen is offered on computers only (phones ran out of memory starting it, and touch drives one player).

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
