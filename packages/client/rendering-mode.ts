/**
 * Whether this page is drawn without a GPU, as in a virtual machine or a remote desktop. There a
 * blur over a printing terminal costs several frames' time on every repaint, so styles.css drops it.
 */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render|software/i;

/** Not every software renderer counts as a "performance caveat", so its name decides. */
export function softwareRenderer(gl: WebGL2RenderingContext): string | null {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return SOFTWARE_RENDERER.test(name) ? name : null;
}

function drawsWithoutGpu(document: Document): boolean {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  if (!gl) return true;
  const software = softwareRenderer(gl);
  // The terminals need the page's few contexts.
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return software !== null;
}

export function markSoftwareRendering(document: Document): void {
  document.documentElement.toggleAttribute('data-software-rendering', drawsWithoutGpu(document));
}
