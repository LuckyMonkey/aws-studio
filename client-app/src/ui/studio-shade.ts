/** The startup shade drawn by index.html. Absent in tests and pages without it. */
interface Shade { step(text: string, fraction?: number): void; fail(message: string): void; done(): void }
const shade = (): Shade | undefined => (globalThis as { studioShade?: Shade }).studioShade;
export function shadeStep(text: string, fraction?: number): void { shade()?.step(text, fraction); }
export function shadeFail(message: string): void { shade()?.fail(message); }
export function shadeDone(): void { shade()?.done(); }
export function markStarted(): void {
  (globalThis as { studioStarted?: boolean }).studioStarted = true;
  console.log("[aws-studio] application module started", { base: import.meta.env.BASE_URL, path: location.pathname });
}
