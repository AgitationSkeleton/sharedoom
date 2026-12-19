// No Rest for the Living (Nerve Software, 2010): nerve.wad from Doom 3: BFG Edition or the 2024
// re-release, the player's own (retail: never sent to anyone). Crispy Doom plays a file named
// nerve.wad on Doom II as its own expansion (d_pwad.c): the level order, names and music, MAP04's
// secret exit to MAP09, and the ending after MAP08. identify.js knows the file by its levels.
export const NERVE_EPISODE = Object.freeze({ id: 'doom2.nerve', title: 'No Rest for the Living', nerve: true, map: 1,
  maps: [[1, 'The Earth Base'], [2, 'The Pain Labs'], [3, 'Canyon of the Dead'], [4, 'Hell Mountain'], [5, 'Vivisection'],
    [6, 'Inferno of Blood'], [7, "Baron's Banquet"], [8, 'Tomb of Malevolence'], [9, 'March of Demons']] });
