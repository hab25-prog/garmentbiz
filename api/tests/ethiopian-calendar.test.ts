import assert from "node:assert/strict";
import test from "node:test";
import {
  ethiopianToGregorian,
  formatCalendarDate,
  gregorianToEthiopian,
  isValidEthiopianDate,
  normalizeCalendarDateInput,
} from "../src/shared/ethiopian-calendar.ts";
import { calendarInputToGregorian, formatDualCalendarTimestamp, getDualCalendarDate, getDualCalendarMonth } from "../../web/src/app/calendar/calendar-date.ts";

const vectors = [
  { ethiopian: { year: 2016, month: 1, day: 1 }, gregorian: "2023-09-12" },
  { ethiopian: { year: 2017, month: 1, day: 1 }, gregorian: "2024-09-11" },
  { ethiopian: { year: 2015, month: 13, day: 6 }, gregorian: "2023-09-11" },
  { ethiopian: { year: 2016, month: 13, day: 5 }, gregorian: "2024-09-10" },
  { ethiopian: { year: 2019, month: 4, day: 2 }, gregorian: "2026-12-11" },
] as const;

test("Ethiopian new year, leap Pagume, and shared frontend/backend vectors agree", () => {
  for (const vector of vectors) {
    assert.equal(formatCalendarDate(ethiopianToGregorian(vector.ethiopian)), vector.gregorian);
    assert.deepEqual(gregorianToEthiopian({
      year: Number(vector.gregorian.slice(0, 4)),
      month: Number(vector.gregorian.slice(5, 7)),
      day: Number(vector.gregorian.slice(8, 10)),
    }), vector.ethiopian);
    assert.equal(calendarInputToGregorian({ calendar: "ETHIOPIAN", ...vector.ethiopian }), vector.gregorian);
    assert.equal(normalizeCalendarDateInput({ calendar: "ETHIOPIAN", ...vector.ethiopian }), vector.gregorian);
  }
});

test("Pagume length and malformed dates are validated strictly", () => {
  assert.equal(isValidEthiopianDate({ year: 2015, month: 13, day: 6 }), true);
  assert.equal(isValidEthiopianDate({ year: 2016, month: 13, day: 6 }), false);
  assert.throws(() => normalizeCalendarDateInput({ calendar: "ETHIOPIAN", year: 2016, month: 13, day: 6 }), /Invalid Ethiopian/);
  assert.throws(() => normalizeCalendarDateInput({ calendar: "ETHIOPIAN", year: 2016, month: 0, day: 1 }));
  assert.throws(() => normalizeCalendarDateInput("2026-02-30"));
  assert.throws(() => normalizeCalendarDateInput({ calendar: "ETHIOPIAN", year: 2016, month: 1, day: 1, converted: "2023-09-12" }));
});

test("legacy Gregorian date-only strings remain valid and canonical", () => {
  assert.equal(normalizeCalendarDateInput("2024-02-29"), "2024-02-29");
  assert.equal(normalizeCalendarDateInput({ calendar: "GREGORIAN", year: 2024, month: 2, day: 29 }), "2024-02-29");
  assert.throws(() => normalizeCalendarDateInput("2023-02-29"));
});

test("round trips remain stable across Ethiopian and Gregorian boundaries", () => {
  for (let year = 1990; year <= 2040; year += 1) {
    for (const month of [1, 2, 6, 9, 12, 13]) {
      const day = month === 13 ? (year % 4 === 3 ? 6 : 5) : 30;
      const gregorian = ethiopianToGregorian({ year, month, day });
      assert.deepEqual(gregorianToEthiopian(gregorian), { year, month, day });
    }
  }
});

test("timestamp calendar day and time use the same Addis Ababa instant at midnight boundary", () => {
  const before = formatDualCalendarTimestamp("2026-12-10T20:59:59.999Z", "en");
  const at = formatDualCalendarTimestamp("2026-12-10T21:00:00.000Z", "en");
  assert.match(before.gregorian, /December 10, 2026/);
  assert.match(at.gregorian, /December 11, 2026/);
  assert.match(at.ethiopian, /Tahsas 2, 2019/);
  assert.equal(before.localTime, "23:59");
  assert.equal(at.localTime, "00:00");
});

test("date-only dual display is calendar-based and supports Amharic", () => {
  assert.deepEqual(getDualCalendarDate("2023-09-12", "en"), { gregorian: "September 12, 2023", ethiopian: "Meskerem 1, 2016" });
  const amharic = getDualCalendarDate("2023-09-12", "am");
  assert.match(amharic.ethiopian, /መስከረም/);
});

test("dual month formatting reports full Ethiopian span across month and Ethiopian year boundaries", () => {
  assert.deepEqual(getDualCalendarMonth("2023-09", "en"), {
    ethiopian: "Nehase 26, 2015 – Meskerem 19, 2016",
    gregorian: "September 2023",
  });
  assert.deepEqual(getDualCalendarMonth("2024-09", "en"), {
    ethiopian: "Nehase 26, 2016 – Meskerem 20, 2017",
    gregorian: "September 2024",
  });
  const amharic = getDualCalendarMonth("2023-09", "am");
  assert.match(amharic.ethiopian, /ነሐሴ/);
  assert.match(amharic.ethiopian, /መስከረም/);
  assert.match(amharic.gregorian, /2023/);
});

test("dual month formatting handles periods spanning Ethiopian months and rejects invalid input", () => {
  assert.deepEqual(getDualCalendarMonth("2026-12", "en"), {
    ethiopian: "Hidar 22, 2019 – Tahsas 22, 2019",
    gregorian: "December 2026",
  });
  assert.deepEqual(getDualCalendarMonth("2024-02", "en"), {
    ethiopian: "Tir 23, 2016 – Yekatit 21, 2016",
    gregorian: "February 2024",
  });
  assert.throws(() => getDualCalendarMonth("2026-13"), /Invalid Gregorian month/);
  assert.throws(() => getDualCalendarMonth("2026-1"), /YYYY-MM/);
});
