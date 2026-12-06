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
