import { CARS, isCarId, resolveCarId, type CarId } from "@/lib/cars/car-registry";

/**
 * The car the player drives, kept in the browser. Apart from player-settings.ts, which every page loads (the language
 * provider reads it): the car registry brings the cars' physics and sounds with it, which only the game needs.
 */
const CAR_STORAGE_KEY = "bugesera.vehicle";

/** The car a first start drives: the LC26, else (a copy that doesn't list it, a clone) the first car listed */
const defaultCarId = (): CarId => (isCarId("lc26") ? "lc26" : CARS[0].id);

/** The car to drive: `?car=` in the URL, else the last choice, else the default */
export function loadCarChoice(): CarId {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("car");
    const linked = resolveCarId(fromUrl);
    if (linked) return linked;
    return resolveCarId(localStorage.getItem(CAR_STORAGE_KEY)) ?? defaultCarId();
  } catch {
    return defaultCarId();
  }
}

export function saveCarChoice(car: CarId) {
  try {
    localStorage.setItem(CAR_STORAGE_KEY, car);
  } catch {
    // Storage unavailable: the choice lasts for this session only
  }
}
