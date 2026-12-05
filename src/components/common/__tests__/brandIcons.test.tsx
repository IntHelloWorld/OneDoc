// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { OneDocAiPrismIcon, OneDocBrandLogo } from "../BrandIcons";

afterEach(() => {
  cleanup();
});

describe("common/BrandIcons: Porcelain Azure v2 brand SVGs", () => {
  it("renders OneDocBrandLogo as a 24px rounded 7px azure-to-sky badge with white folded-page SVG", () => {
    const { container } = render(<OneDocBrandLogo ariaLabel="OneDoc Logo" />);
    const badge = screen.getByRole("img", { name: "OneDoc Logo" });
    expect(badge.style.width).toBe("24px");
    expect(badge.style.height).toBe("24px");
    expect(badge.style.borderRadius).toBe("7px");
    expect(badge.style.background).toContain("#2563EB");
    expect(badge.style.background).toContain("#38BDF8");

    const svg = container.querySelector("svg");
    expect(svg).toBeTruthy();
    expect(svg?.getAttribute("stroke")).toBe("#FFFFFF");
    expect(container.querySelector("path")?.getAttribute("d")).toContain("M14 2H6");
    expect(container.innerHTML).not.toMatch(/indigo|violet|bg-zinc-900|bg-black/i);
  });

  it("renders OneDocAiPrismIcon with four-point optical prism inside azure-to-sky halo/ring and supports size variants", () => {
    const { container, rerender } = render(
      <OneDocAiPrismIcon ariaLabel="OneDoc AI" size="sm" />
    );
    const svg = screen.getByRole("img", { name: "OneDoc AI" });
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.getAttribute("height")).toBe("20");

    const stops = [...container.querySelectorAll("linearGradient stop")].map(
      (s) => s.getAttribute("stop-color")
    );
    expect(stops).toContain("#2563EB");
    expect(stops).toContain("#38BDF8");
    expect(container.querySelector("path")?.getAttribute("d")).toContain("M12 5.4");
    expect(container.innerHTML).not.toMatch(/indigo|violet|purple|#4f46e5/i);

    rerender(<OneDocAiPrismIcon ariaLabel="OneDoc AI" size="lg" variant="halo" />);
    expect(screen.getByRole("img", { name: "OneDoc AI" }).getAttribute("width")).toBe(
      "32"
    );

    rerender(<OneDocAiPrismIcon ariaLabel="OneDoc AI" size={28} variant="plain" />);
    const plainSvg = screen.getByRole("img", { name: "OneDoc AI" });
    expect(plainSvg.getAttribute("width")).toBe("28");
    expect(plainSvg.querySelector("circle")?.getAttribute("stroke")).toBe("#2563EB");
  });

  it("assigns distinct SVG gradient IDs across multiple OneDocAiPrismIcon instances", () => {
    const { container } = render(
      <div>
        <OneDocAiPrismIcon size="xs" />
        <OneDocAiPrismIcon size="md" />
      </div>
    );
    const gradIds = [...container.querySelectorAll("linearGradient")].map((g) =>
      g.getAttribute("id")
    );
    expect(gradIds.length).toBe(4);
    expect(new Set(gradIds).size).toBe(4);
  });
});
