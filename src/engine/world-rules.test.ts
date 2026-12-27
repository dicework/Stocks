import { describe, it } from "node:test";

import { DEFAULT_CONFIG } from "../config.ts";
import { closeTo, equal } from "../core/testing.ts";
import type { ClosePoint } from "../data/types.ts";
import { bigMove, type Driver, DRIVERS, driverOf, type DriverState, driverState, measureRule, monthEnds, monthsBefore, reliable, touches, WORLD_RULES, type WorldCompany, worldLines } from "./world-rules.ts";

const { world } = DEFAULT_CONFIG.trends;
const oil = driverOf("oil");
const rates = driverOf("rates");
const at = (date: string, close: number): ClosePoint => ({ date, close });
const state = (id: Driver["id"], yearChange: number | null): DriverState => ({ id, date: "2026-12-24", value: 1, yearChange, monthChange: 0 });
const company = (symbol: string, industry: string | null, exchange = "NYSE"): WorldCompany => ({ symbol, providerSymbol: `${exchange}:${symbol}`, industry });
const rule = (fund: string) => WORLD_RULES.find((r) => r.fund === `AMEX:${fund}`) as (typeof WORLD_RULES)[number];

describe("driverState", () => {
  it("compares with the same calendar day, or the last session before it", () => {
    // 24 December 2025 is missing, so the 23rd counts; the 26th is too late.
    const s = driverState(oil, [at("2025-12-23", 60), at("2025-12-26", 70), at("2026-11-24", 100), at("2026-12-24", 90)]);
    closeTo(s?.yearChange, 50);
    closeTo(s?.monthChange, -10);
    equal([s?.date, s?.value], ["2026-12-24", 90]);
  });

  it("counts interest rates in points, not percent", () => {
    closeTo(driverState(rates, [at("2025-12-24", 4), at("2026-12-24", 5)])?.yearChange, 1);
  });

  it("does not guess when the older price is missing", () => {
    equal(driverState(oil, [at("2026-06-01", 60), at("2026-12-24", 90)])?.yearChange, null);
    // The only older price is eleven days before the day wanted.
    equal(driverState(oil, [at("2025-12-13", 60), at("2026-12-24", 90)])?.yearChange, null);
    equal(driverState(oil, []), null);
  });

  it("steps back by whole months, to the last day of a shorter one", () => {
    equal([monthsBefore("2026-12-24", 12), monthsBefore("2026-01-15", 1), monthsBefore("2026-03-31", 1), monthsBefore("2028-02-29", 12)], ["2025-12-24", "2025-12-15", "2026-02-28", "2027-02-28"]);
  });
});

describe("bigMove", () => {
  it("uses each driver's own limit", () => {
    equal([bigMove(oil, 20, world), bigMove(oil, 19.9, world), bigMove(oil, -20, world), bigMove(oil, null, world)], ["up", null, "down", null]);
    equal([bigMove(driverOf("dollar"), 5, world), bigMove(driverOf("dollar"), -4.9, world)], ["up", null]);
    equal([bigMove(rates, 0.5, world), bigMove(rates, -0.6, world), bigMove(rates, 0.4, world)], ["up", "down", null]);
  });
});

describe("worldLines", () => {
  const xom = company("XOM", "Integrated Oil");
  const eqt = company("EQT", "Oil & Gas Production");

  it("says who is helped or hurt, the other way round when the driver falls", () => {
    const up = worldLines([state("oil", 42)], [xom, eqt], [xom], world)[0];
    equal([up?.direction, up?.effects.map((e) => [e.group, e.effect, e.followed, e.yours])], ["up", [["oil producers", "helps", ["XOM"], ["XOM"]]]]);
    equal(up?.knockOn?.startsWith("Petrol, road transport"), true);
    equal(worldLines([state("oil", -30)], [], [], world)[0]?.effects[0]?.effect, "hurts");
    // A stronger dollar hurts, a weaker one helps.
    equal([worldLines([state("dollar", 6)], [], [], world)[0]?.effects[0]?.effect, worldLines([state("dollar", -6)], [], [], world)[0]?.effects[0]?.effect], ["hurts", "helps"]);
  });

  it("stays silent where the rule was close to a coin toss", () => {
    // Gas producers trailed the market in half of the years gas rose, but in most years it fell.
    equal(worldLines([state("gas", 40)], [eqt], [], world)[0]?.effects, []);
    equal(worldLines([state("gas", -40)], [eqt], [], world)[0]?.effects[0]?.followed, ["EQT"]);
    equal(worldLines([state("rates", 0.9)], [], [], world)[0]?.effects.map((e) => e.group), ["property companies", "electricity and water companies"]);
    equal([reliable({ pct: 100, months: 6 }, world), reliable({ pct: 60, months: 24 }, world), reliable({ pct: 59, months: 200 }, world)], [false, true, false]);
  });

  it("puts big moves first and says nothing about small or unknown ones", () => {
    const lines = worldLines([state("copper", 3), state("gold", null), state("rates", 0.9)], [], [], world);
    equal(lines.map((l) => [l.id, l.direction, l.effects.length]), [["rates", "up", 2], ["copper", null, 0], ["gold", null, 0]]);
  });
});

describe("touches", () => {
  it("goes by industry, or by ticker where no industry fits", () => {
    equal([touches(rule("XLU"), company("CEG", "Electric Utilities", "NASDAQ")), touches(rule("XLU"), company("GEV", "Electrical Products")), touches(rule("XLU"), company("X", null))], [true, false, false]);
    // A uranium miner shares its industry with copper miners.
    equal([touches(rule("COPX"), company("CCJ", "Other Metals/Minerals")), touches(rule("COPX"), company("FCX", "Other Metals/Minerals"))], [false, true]);
    // A gas producer is not an oil producer, whatever its industry says.
    equal([touches(rule("XLE"), company("EQT", "Oil & Gas Production")), touches(rule("FCG"), company("EQT", "Oil & Gas Production"))], [false, true]);
  });
});

describe("measureRule", () => {
  const months = (entries: Record<string, number>): Map<string, number> => new Map(Object.entries(entries));
  const market = months({ "2020-01": 100, "2021-01": 110, "2022-01": 121 });

  it("counts the years in which the group beat the market, by direction", () => {
    const driver = months({ "2020-01": 100, "2021-01": 130, "2022-01": 91 });
    // Up 30%: the fund gains 20 against 10. Down 30%: it gains 5 against 10.
    const fund = months({ "2020-01": 100, "2021-01": 120, "2022-01": 126 });
    equal(measureRule({ whenUp: "better" }, "percent", 20, { driver, fund, market }), { up: { pct: 100, months: 1 }, down: { pct: 100, months: 1 } });
    equal(measureRule({ whenUp: "worse" }, "percent", 20, { driver, fund, market }), { up: { pct: 0, months: 1 }, down: { pct: 0, months: 1 } });
  });

  it("leaves out small moves and months with a missing price", () => {
    const driver = months({ "2020-01": 100, "2021-01": 119, "2022-01": 200 });
    equal(measureRule({ whenUp: "better" }, "percent", 20, { driver, fund: months({ "2020-01": 1, "2021-01": 2 }), market }), { up: { pct: 0, months: 0 }, down: { pct: 0, months: 0 } });
  });

  it("uses finished months only", () => {
    equal([...monthEnds([at("2026-10-30", 1), at("2026-11-27", 2), at("2026-11-30", 3), at("2026-12-24", 4)], "2026-12-27")], [["2026-10", 1], ["2026-11", 3]]);
  });
});

describe("WORLD_RULES", () => {
  it("covers every driver", () => {
    equal(DRIVERS.filter((d) => !WORLD_RULES.some((r) => r.driver === d.id)), []);
    equal(WORLD_RULES.length, 8);
  });
});
