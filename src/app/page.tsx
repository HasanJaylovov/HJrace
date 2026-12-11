import { HomeHub } from "@/components/home/HomeHub";
import { HostedOnlyPage } from "@/components/home/HostedOnlyPage";
import { NoBrowserTranslate } from "@/components/NoBrowserTranslate";
import { CARS } from "@/lib/cars/car-registry";
import { buildHomeData } from "@/lib/home/build-home-data";
import { CIRCUIT_VENUES } from "@/lib/track-registry";

/** The home page: the game's circuits, cars and press, with Drive into the game at /play */
export default function HomePage() {
  // A copy with nothing to drive (a clone without the hosted content) says where the game is played
  if (CIRCUIT_VENUES.length === 0) return <HostedOnlyPage missing="circuits" />;
  if (CARS.length === 0) return <HostedOnlyPage missing="cars" />;

  const data = buildHomeData();

  // Old links to "/" that belong to the game go on to /play from the root layout (forward-to-game.ts)
  return (
    <>
      <NoBrowserTranslate />
      <HomeHub data={data} />
      <a
        href="/quick-race"
        className="fixed right-4 top-4 z-[120] rounded-xl border border-[#caff00]/60 bg-[#080b0d]/90 px-4 py-3 text-xs font-black tracking-[0.12em] text-[#caff00] shadow-2xl backdrop-blur transition hover:bg-[#caff00] hover:text-black sm:right-7 sm:top-7"
      >
        HJ RACE · QUICK DRIVE ↗
      </a>
    </>
  );
}
