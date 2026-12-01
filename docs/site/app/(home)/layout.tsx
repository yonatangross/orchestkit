import type { ReactNode } from "react";
import { HomeLayout } from "fumadocs-ui/layouts/home";
import { baseOptions } from "@/app/layout.config";
import { AudienceToggle } from "@/components/audience/audience-toggle";
import { HomeShell } from "@/components/home-shell";
import { SiteFooter } from "@/components/site-footer";
import { HomeContainer } from "./home-container";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <HomeLayout
      {...baseOptions}
      // Humans | Agents: the toggle renders on "/" only (approved round 2).
      nav={{ ...baseOptions.nav, children: <AudienceToggle dir="ltr" /> }}
      slots={{ container: HomeContainer }}
    >
      <HomeShell>
        {children}
        <SiteFooter />
      </HomeShell>
    </HomeLayout>
  );
}
