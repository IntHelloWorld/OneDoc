import { fireEvent, screen } from "@testing-library/react";

/** Enter the actual opt-in range editor before exercising its controls. */
export function chooseLegacyStudio() {
  const properties = screen.queryByTestId("studio-direct-properties");
  if (properties) fireEvent.click(properties);
  fireEvent.click(screen.getByTestId("studio-legacy-mode"));
}
