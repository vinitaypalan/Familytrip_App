import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, TextField } from "./ui";

describe("form components", () => {
  it("associates field hints and errors with the input", () => {
    render(
      <TextField
        error="Enter a valid email address."
        hint="We will never share your address."
        label="Email address"
        name="email"
        type="email"
      />,
    );

    const field = screen.getByRole("textbox", { name: "Email address" });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe("email-hint email-error");
    expect(screen.getByText("We will never share your address.")).toBeTruthy();
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
  });

  it("runs a button action when activated", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save changes</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onClick).toHaveBeenCalledOnce();
  });
});
