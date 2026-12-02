import { HOSTED_ORIGIN } from "@/lib/hosted-content";
import { LEAD, READ, SiteIntro, SitePage, TEXT_LINK } from "@/components/home/SitePage";

/**
 * The home page and the car list of a copy that lists no circuit or no car: a static export of a clone, without the
 * hosted files (`hosted-content.ts`). It has nothing to drive, so it says where the game is played.
 */
export function HostedOnlyPage({ title }: { title: string }) {
  return (
    <SitePage action={null}>
      <SiteIntro title={title}>
        <p className={LEAD}>
          LibreCorsa&apos;s circuits and cars, RISE Motordrome and the LC26 and LC25 Prototypes among them, are served on
          librecorsa.org only: a copy of the repository doesn&apos;t carry them.
        </p>
        <p className={READ}>
          Play the game at{" "}
          <a href={`${HOSTED_ORIGIN}/play`} className={TEXT_LINK}>
            librecorsa.org
          </a>
          . To work on it, <code>npm run dev</code> drives RISE Motordrome, the LC26 and the LC25 with their files fetched
          from there; the README says more.
        </p>
      </SiteIntro>
    </SitePage>
  );
}
