"use strict";

/**
 * quiet-hours.js
 * ---------------------------------------------------------------
 * בשעות הלילה אין תגובות חדשות, וכל קריאה מ-Firestore רק מקרבת את סוף
 * המכסה היומית של Spark. לכן הג'ובים שרצים כל חצי שעה מדלגים לגמרי בין
 * 01:00 ל-07:00 (שעון ישראל) — בלי שום קריאה מ-Firestore.
 *
 * שינוי החלון (למשל 00:00–08:00):
 *   QUIET_HOURS_FROM=0 QUIET_HOURS_TO=8
 * ביטול החלון (למשל לבדיקה):
 *   QUIET_HOURS=off
 *
 * השעה מחושבת תמיד לפי Asia/Jerusalem, ולא לפי שעון השרת (UTC), כדי
 * שהחלון יישאר נכון גם בחורף וגם בקיץ.
 */

function settings() {
  const from = Number(process.env.QUIET_HOURS_FROM ?? 1);
  const to = Number(process.env.QUIET_HOURS_TO ?? 7);
  return {
    from: Number.isFinite(from) ? from : 1,
    to: Number.isFinite(to) ? to : 7,
  };
}

function hourInIsrael() {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jerusalem",
    hour: "numeric",
    hourCycle: "h23",
  }).format(new Date());
  const hour = Number(formatted);
  return Number.isFinite(hour) ? hour % 24 : 0;
}

function isQuietHours() {
  if (String(process.env.QUIET_HOURS || "").toLowerCase() === "off") return false;

  const {from, to} = settings();
  if (from === to) return false;

  const hour = hourInIsrael();
  // חלון שחוצה חצות (למשל 22 עד 7) נבדק בשני הצדדים.
  if (from < to) return hour >= from && hour < to;
  return hour >= from || hour < to;
}

function describeQuietHours() {
  const {from, to} = settings();
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(from)}:00–${pad(to)}:00 (Israel)`;
}

module.exports = {isQuietHours, describeQuietHours, hourInIsrael};
