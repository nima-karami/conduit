interface Page {
  emulateMedia(media: { reducedMotion: 'reduce' | 'no-preference' }): Promise<void>;
  locator(selector: string): { waitFor(options: { state: 'attached' }): Promise<void> };
}

export function still(page: Pick<Page, 'emulateMedia'>): Promise<void>;
export function systemMotion(page: Page, reducedMotion: 'reduce' | 'no-preference'): Promise<void>;
