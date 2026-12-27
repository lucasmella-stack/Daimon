// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { DEFAULT_SETTINGS } from "../../hooks/useDaimonSettings";
import { ProposalTypesSection } from "./ProposalTypesSection";

afterEach(cleanup);

it("las explicaciones van en el «?», no escritas debajo de cada fila", () => {
  render(<ProposalTypesSection settings={DEFAULT_SETTINGS} onUpdateSettings={() => {}} />);
  expect(screen.queryByText(/Temporales viejos/)).toBeNull();
  expect(screen.queryByText(/De qué te avisa Daimon/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Qué es «Archivos basura»" }));
  expect(screen.getByText(/Temporales viejos/)).toBeTruthy();
});

it("cada «Que lo haga Daimon» dice de qué es, para el lector de pantalla", () => {
  render(<ProposalTypesSection settings={DEFAULT_SETTINGS} onUpdateSettings={() => {}} />);
  const names = screen.getAllByRole("button", { name: /Qué es «Que lo haga Daimon/ }).map((button) => button.getAttribute("aria-label"));
  expect(names.length).toBeGreaterThan(1);
  expect(new Set(names).size).toBe(names.length);
});
