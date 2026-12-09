/** The loading shade drawn by index.html (window.studioShade). Absent in tests and pages without it. */
interface Shade { step(text: string, fraction?: number): void; done(): void }
const shade = (): Shade | undefined => (globalThis as { studioShade?: Shade }).studioShade;
export function shadeStep(text: string, fraction?: number): void { shade()?.step(text, fraction); }
export function shadeDone(): void { shade()?.done(); }
export function markStarted(): void { (globalThis as { studioStarted?: boolean }).studioStarted = true; }
