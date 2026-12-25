// Closing brackets and quotes as they are typed, which can be turned off (Preferences › General).
import { Compartment } from '@codemirror/state';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';

let on = true;
const conf = new Compartment();

export const setAutoClose = (v) => { on = v; };
export const autoClose = () => conf.of(on ? closeBrackets() : []);
/** The effect that puts a changed setting to use in an editor. */
export const autoCloseChanged = () => conf.reconfigure(on ? closeBrackets() : []);
/** Backspace between a pair takes both, but only when ForgePad puts in the second. */
export const autoCloseKeys = closeBracketsKeymap.map((k) => ({ ...k, run: (view) => on && k.run(view) }));
