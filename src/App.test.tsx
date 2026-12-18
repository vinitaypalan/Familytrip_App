import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("public landing page", () => {
  it("renders its main landmark, heading and sign-up action", () => {
    render(<App />);

    expect(screen.getByRole("main").id).toBe("main-content");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: /More daydreaming\.Less group-chat scrolling\./,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Plan your first trip" }),
    ).toHaveProperty("href", `${window.location.origin}/signup`);
  });
});
