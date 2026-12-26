import { releasePage } from "@/lib/changelog-archive";
import { ChangelogRail } from "./changelog-rail";

export function ChangelogTimeline() {
  return <ChangelogRail initial={releasePage()} />;
}
