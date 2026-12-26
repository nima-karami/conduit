/**
 * For the mousedown of a button that opens something. A button that shows the keyboard's ring keeps
 * it when it is then pressed with the mouse, and the browser hands it on to whatever the opened
 * panel focuses. Let go of first, the button is focused again by the press itself, without a ring.
 */
export const pressedAfresh = (button: HTMLElement) => button.blur();
