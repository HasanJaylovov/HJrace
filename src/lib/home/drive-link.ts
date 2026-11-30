/**
 * The home page's Drive: the circuit and car are already picked there, so `/play?drive` goes out on track once the
 * circuit has loaded, past the title menu. A plain `/play` opens on the title menu in the garage.
 */
const DRIVE_PARAM = "drive";

/** `/play` (with its base path) as the home page's Drive opens it */
export const driveHref = (playHref: string): string => `${playHref}?${DRIVE_PARAM}`;

/** Whether this page was opened by a Drive link; the mark is taken off the address, so a reload opens the menus */
export function takeDriveLink(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(DRIVE_PARAM)) return false;
    url.searchParams.delete(DRIVE_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    return true;
  } catch {
    return false;
  }
}
