const IN_S = 0.18;
const OUT_S = 0.14;

interface Fade {
  element: HTMLElement;
  shown: number;
  /** A stand-in for a backdrop the page has already taken away. */
  veil: boolean;
}

/**
 * The dimming behind a dialog fades with it. A backdrop's own opacity would take the dialog along,
 * so only its colour and its blur change.
 */
export class Scrims {
  private fades: Fade[] = [];
  /** How far the page is dimmed, from 0 to 1. */
  dimmed = 0;

  get moving() {
    return this.fades.length > 0;
  }
  come(element: HTMLElement) {
    const fade = { element, shown: 0, veil: false };
    this.fades.push(fade);
    this.paint(fade);
  }
  /** `z` is where the backdrop stood. */
  go(z: number) {
    const element = document.createElement('div');
    element.dataset.motionVeil = '';
    element.setAttribute('aria-hidden', 'true');
    element.style.cssText =
      'position:fixed;inset:0;pointer-events:none;background:var(--scrim);backdrop-filter:var(--blur-modal)';
    element.style.zIndex = String(z - 2);
    document.body.append(element);
    this.fades.push({ element, shown: 1, veil: true });
  }
  step(seconds: number) {
    this.fades = this.fades.filter((fade) => {
      fade.shown += fade.veil ? -seconds / OUT_S : seconds / IN_S;
      if (fade.veil ? fade.shown <= 0 : fade.shown >= 1) {
        this.end(fade);
        return false;
      }
      this.paint(fade);
      return true;
    });
  }
  stop() {
    for (const fade of this.fades) this.end(fade);
    this.fades = [];
  }
  private paint({ element, shown, veil }: Fade) {
    this.dimmed = Math.min(1, Math.max(0, shown));
    if (veil) element.style.opacity = shown.toFixed(3);
    else {
      element.style.setProperty(
        'background-color',
        `color-mix(in srgb, var(--scrim) ${(shown * 100).toFixed(1)}%, transparent)`,
      );
      element.style.setProperty(
        'backdrop-filter',
        `var(--blur-modal) opacity(${shown.toFixed(3)})`,
      );
    }
  }
  private end({ element, veil }: Fade) {
    this.dimmed = veil ? 0 : 1;
    if (veil) element.remove();
    else
      for (const name of ['background-color', 'backdrop-filter'])
        element.style.removeProperty(name);
  }
}
