import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DailyReadings, type DailyReadingsAnswer } from "./daily-readings";

const answer = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("@/lib/use-planning", () => ({
  usePlan: () => ({ data: answer.data, reload: vi.fn() }),
  usePlanningDay: () => "2027-01-14",
}));

const day: DailyReadingsAnswer = {
  date: "2027-01-14",
  on: true,
  day: {
    date: "2027-01-14",
    name: "Thursday of the First Week in Ordinary Time",
    readings: [
      { title: "First reading", reference: "Hebrews 3:7-14", text: ["Today if you will hear his voice,"] },
      { title: "Gospel", reference: "Mark 1:40-45", text: ["A leper came to him.", "Jesus was moved."] },
    ],
    reflection: { theme: "He touched him", text: "Who has been kept at a distance?" },
  },
};

describe("DailyReadings", () => {
  beforeEach(() => { answer.data = day; });

  it("shows nothing to someone who has not asked for them", () => {
    answer.data = { date: "2027-01-14", on: false, day: null };
    expect(render(<DailyReadings />).container).toBeEmptyDOMElement();
  });

  it("shows the theme at once and a reading only when it is chosen", () => {
    render(<DailyReadings />);
    expect(screen.getByRole("heading", { name: "He touched him" })).toBeInTheDocument();
    expect(screen.queryByText("A leper came to him.")).not.toBeInTheDocument();

    const gospel = screen.getByRole("button", { name: /Gospel/ });
    fireEvent.click(gospel);
    expect(gospel).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("article", { name: "Gospel, Mark 1:40–45" })).toHaveTextContent("Jesus was moved.");

    fireEvent.click(gospel);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("says which words are not the Church's, before anything is opened", () => {
    render(<DailyReadings />);
    expect(screen.getByText(/written with AI.*not Church teaching/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /First reading/ }));
    expect(screen.getByText(/World English Bible/)).toHaveTextContent(/differ from those read at Mass/);
  });

  it("links to the wording read at Mass on the same day, without saying where from", () => {
    render(<DailyReadings />);
    const link = screen.getByRole("link", { name: /Mass wording/ });
    expect(link).toHaveAttribute("href", "https://universalis.com/20270114/mass.htm");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });

  it("does not pass off yesterday's readings, kept on the device, as today's", () => {
    answer.data = { ...day, date: "2027-01-13" };
    render(<DailyReadings />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText(/once you are connected/)).toBeInTheDocument();
  });

  it("says so when the readings do not reach today", () => {
    answer.data = { ...day, day: null };
    render(<DailyReadings />);
    expect(screen.getByText("There are no readings for this date yet.")).toBeInTheDocument();
  });
});
