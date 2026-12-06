// Key names and the Doom key codes the engine's config files use (doomkeys.h).
// Bindings are stored as KeyboardEvent.code ("KeyW", "ArrowUp", "Mouse0").

const F = 0x80;
const CODES = {
  ArrowRight: 0xae, ArrowLeft: 0xac, ArrowUp: 0xad, ArrowDown: 0xaf,
  Escape: 27, Enter: 13, NumpadEnter: 13, Tab: 9, Backspace: 0x7f, Pause: 0xff,
  Equal: 0x3d, Minus: 0x2d, Space: 32,
  ShiftLeft: F + 0x36, ShiftRight: F + 0x36, ControlLeft: F + 0x1d, ControlRight: F + 0x1d,
  AltLeft: F + 0x38, AltRight: F + 0x38, CapsLock: F + 0x3a, NumLock: F + 0x45, ScrollLock: F + 0x46,
  PrintScreen: F + 0x59, Home: F + 0x47, End: F + 0x4f, PageUp: F + 0x49, PageDown: F + 0x51,
  Insert: F + 0x52, Delete: F + 0x53,
  F1: F + 0x3b, F2: F + 0x3c, F3: F + 0x3d, F4: F + 0x3e, F5: F + 0x3f, F6: F + 0x40,
  F7: F + 0x41, F8: F + 0x42, F9: F + 0x43, F10: F + 0x44, F11: F + 0x57, F12: F + 0x58,
  Numpad0: F + 0x52, Numpad1: F + 0x4f, Numpad2: 0xaf, Numpad3: F + 0x51, Numpad4: 0xac,
  Numpad5: F + 0x4c, Numpad6: 0xae, Numpad7: F + 0x47, Numpad8: 0xad, Numpad9: F + 0x49,
  NumpadDivide: 47, NumpadAdd: 43, NumpadSubtract: 45, NumpadMultiply: 42, NumpadDecimal: 0,
  Comma: 44, Period: 46, Slash: 47, Semicolon: 59, Quote: 39, BracketLeft: 91, BracketRight: 93,
  Backslash: 92, Backquote: 96, IntlBackslash: 92,
};
for (let i = 0; i < 26; i++) CODES['Key' + String.fromCharCode(65 + i)] = 97 + i;
for (let i = 0; i < 10; i++) CODES['Digit' + i] = 48 + i;

/** Doom key value for a KeyboardEvent.code, or -1 if none. */
export function doomKey(code) {
  return code in CODES ? CODES[code] : -1;
}

/** Mouse button index (0 left, 1 right, 2 middle, ...) for "MouseN", or -1. */
export function mouseButton(code) {
  const m = /^Mouse(\d)$/.exec(code || '');
  return m ? Number(m[1]) : -1;
}

const NAMES = {
  ArrowRight: 'Right', ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down', Escape: 'Esc',
  ShiftLeft: 'Shift', ShiftRight: 'Shift', ControlLeft: 'Ctrl', ControlRight: 'Ctrl',
  AltLeft: 'Alt', AltRight: 'Alt', Space: 'Space', Backspace: 'Backspace', Enter: 'Enter',
  // Doom's mouse button order: 0 left, 1 right, 2 middle, 3/4 wheel up/down
  Mouse0: 'Mouse L', Mouse1: 'Mouse R', Mouse2: 'Mouse M', Mouse3: 'Wheel up', Mouse4: 'Wheel dn',
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[',
  BracketRight: ']', Backslash: '\\', Backquote: '`', Equal: '=', Minus: '-',
};

// Gamepad buttons, standard mapping ('Pad0'..'Pad16')
export const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3',
  'D-up', 'D-down', 'D-left', 'D-right', 'Home'];

// The same buttons as labelled on Nintendo pads (by position: the bottom one is B)
export const PAD_NAMES_NINTENDO = ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', 'Minus', 'Plus', 'L3', 'R3',
  'D-up', 'D-down', 'D-left', 'D-right', 'Home'];

/**
 * Is this a Nintendo-style pad, from Gamepad.id? Chrome: "Pro Controller (STANDARD GAMEPAD
 * Vendor: 057e Product: 2009)"; Firefox: "057e-2009-Pro Controller"; third-party Switch and
 * GameCube-style pads mostly report as a Pro Controller or with Nintendo's vendor id 057e.
 */
export function nintendoPad(id) {
  const s = String(id || '').toLowerCase();
  if (/xbox|xinput/.test(s)) return false;
  return /vendor:\s*057e|(^|[^0-9a-f])057e-|nintendo|pro controller|switch|gamecube|joy-con|powera/.test(s);
}

/** Gamepad button index for "PadN", or -1. */
export function padButton(code) {
  const m = /^Pad(\d+)$/.exec(code || '');
  return m ? Number(m[1]) : -1;
}

/** Short display name for a binding code. */
export function keyName(code, padKind = 'standard') {
  if (!code) return '---';
  if (padButton(code) >= 0) return (padKind === 'nintendo' ? PAD_NAMES_NINTENDO : PAD_NAMES)[padButton(code)] || code;
  if (NAMES[code]) return NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Kp ' + code.slice(6);
  return code;
}

/** Binding code for a DOM MouseEvent.button (DOM: 0 left, 1 middle, 2 right). */
export function mouseCode(domButton) {
  const doom = { 0: 0, 1: 2, 2: 1, 3: 5, 4: 6 }[domButton];
  return doom === undefined ? '' : 'Mouse' + doom;
}

/** Can this code be bound? */
export function bindable(code) {
  return doomKey(code) >= 0 || mouseButton(code) >= 0;
}
