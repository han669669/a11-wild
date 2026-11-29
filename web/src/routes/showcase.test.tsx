import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/lib/session";
import { Showcase } from "./showcase";

describe("Showcase", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks non-owners from viewing the showcase", () => {
    render(
      <MemoryRouter>
        <SessionProvider value={{ email: "member@example.com", role: "member" }}>
          <Showcase />
        </SessionProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText(/private to the studio owner/i)).toBeInTheDocument();
  });

  it("renders the showreel, curated ads with brand filtering, and the separate cake slices section", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          imagesMade: 2031,
          reel: { viewUrl: "https://bucket.example/reel.mp4", posterUrl: "https://bucket.example/poster.jpg", title: "Showreel" },
          appendix: { viewUrl: "https://bucket.example/slices.jpg", title: "Real Cake Slices", note: "Actual studio cake slices." },
          items: [
            { id: "a1", brand: "Oatside", title: "Last one already?", why: "Fridge truth.", kinds: ["v2", "v3"], viewUrl: "https://bucket.example/1.jpg", addedAt: "2026-11-29T00:00:00Z" },
            { id: "a2", brand: "IRVINS", title: "ONCE YOU START.", why: "Bold pouch.", kinds: ["v2", "v3"], viewUrl: "https://bucket.example/2.jpg", addedAt: "2026-11-29T00:00:00Z" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <SessionProvider value={{ email: "owner@example.com", role: "owner" }}>
          <Showcase />
        </SessionProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: /static ads built to stop the scroll/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /play showreel/i })).toBeInTheDocument();
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Real Cake Slices" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Oatside/i }));
    expect(screen.getByRole("button", { name: /Open Oatside: Last one already/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open IRVINS/i })).not.toBeInTheDocument();
  });
});
