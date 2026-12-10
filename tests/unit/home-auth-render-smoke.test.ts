import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { WelcomeSlides } from "@/app/(auth)/welcome/slides";
import { IconInput, PasswordInput } from "@/app/(auth)/fields";
import ForgotPasswordPage from "@/app/(auth)/forgot-password/page";
import { Greeting, dayPart } from "@/components/home/greeting";
import { HomeHeader } from "@/components/home/home-header";
import { HomeRow } from "@/components/home/home-row";
import { SyncRow } from "@/components/home/sync-row";

describe("home + auth UI smoke render", () => {
  it("renders the welcome carousel with three slides", () => {
    const html = renderToString(createElement(WelcomeSlides));
    expect(html).toContain("Turn your observations, photos and measurements");
    expect((html.match(/aria-roledescription="slide"/g) ?? []).length).toBe(3);
  });
  it("renders auth fields keeping e2e ids and a non-submit eye toggle", () => {
    const html = renderToString(createElement("form", null,
      createElement(IconInput, { icon: null, label: "Email", id: "email", name: "email" }),
      createElement(PasswordInput, { id: "password", name: "password" })));
    expect(html).toContain('id="email"');
    expect(html).toContain('id="password"');
    expect(html).toContain('type="password"');
    expect(html).toContain('type="button"');
    expect(html).toContain("Show password");
  });
  it("forgot-password page is honest and links to support", () => {
    const html = renderToString(createElement(ForgotPasswordPage));
    expect(html).toContain("Password reset emails aren&#x27;t set up yet — ask your company owner or admin");
    expect(html).toContain("More → Team");
    expect(html).toContain('href="/support"');
  });
  it("greeting renders a neutral fallback on the server", () => {
    expect(renderToString(createElement(Greeting))).toContain("Hello.");
    expect([dayPart(6), dayPart(13), dayPart(20), dayPart(2)]).toEqual(["morning", "afternoon", "evening", "evening"]);
  });
  it("renders the home header, rows and sync row", () => {
    expect(renderToString(createElement(HomeHeader))).toContain('href="/app/notifications"');
    expect(renderToString(createElement(HomeRow, { href: "/app/projects", icon: null, label: "Projects", meta: "3 active" }))).toContain("3 active");
    expect(renderToString(createElement(SyncRow))).toContain("All synced");
  });
});
