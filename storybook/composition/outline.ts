import { onCompositionCommit } from './commit-hook';
import { compositionElements } from './read-composition';

let selected: string | null = null;
let layer: HTMLDivElement | undefined;
let frame = 0;

function draw() {
  frame = 0;
  if (!selected) return;
  if (!layer) {
    layer = document.createElement('div');
    layer.dataset.compositionOutline = '';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText =
      'position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:2147483647';
    document.body.append(layer);
  }
  const name = selected.slice(selected.lastIndexOf('#') + 1);
  const boxes = compositionElements(selected).flatMap((element) => {
    const { top, left, width, height } = element.getBoundingClientRect();
    if (!width || !height) return [];
    const box = document.createElement('div');
    Object.assign(box.style, {
      position: 'absolute',
      boxSizing: 'border-box',
      border: '2px solid var(--accent)',
      top: `${top}px`,
      left: `${left}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
    const label = document.createElement('span');
    label.textContent = name;
    label.style.cssText =
      'position:absolute;top:0;right:0;background:var(--accent);color:var(--on-accent);padding:2px 4px';
    box.append(label);
    return [box];
  });
  layer.replaceChildren(...boxes);
}

function scheduleDraw() {
  if (selected && !frame) frame = requestAnimationFrame(draw);
}

export function outlineComponent(id: string | null) {
  selected = id;
  if (id) scheduleDraw();
  else {
    layer?.remove();
    layer = undefined;
  }
}

onCompositionCommit(scheduleDraw);
window.addEventListener('resize', scheduleDraw);
window.addEventListener('scroll', scheduleDraw, true);
