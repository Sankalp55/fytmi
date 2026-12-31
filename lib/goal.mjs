// Pure calculations: no database, no clock of its own. Everything is in kg, cm and kcal.

const DAY = 86400000;
const KCAL_PER_KG = 7700;
export const ACTIVITY = { low: 1.2, light: 1.375, moderate: 1.55, high: 1.725 };

// Adding 0 turns -0 into 0.
export const round = (n, d = 1) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d + 0);
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export const LB = 0.45359237;
/** "81.2 kg". Weight is always in kg, whatever units heights and lengths are in. */
export const weightText = (kg, d = 1) => `${round(kg, d)} kg`;

/** Dates are plain local calendar days, "YYYY-MM-DD". */
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const dayNumber = (s) => Math.round(Date.parse(`${s}T00:00:00Z`) / DAY);
export const fromDayNumber = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (s, n) => fromDayNumber(dayNumber(s) + n);
export const daysBetween = (a, b) => dayNumber(b) - dayNumber(a);
/** Monday of the week that holds the day. */
export const weekStart = (s) => addDays(s, -((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7));

/** The calendar day a moment falls on, on this computer or in the time zone given ("Asia/Kolkata"). */
export function localDate(d = new Date(), zone = undefined) {
  if (zone) return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Smooths daily water-weight noise. Gaps count: after a week away the new reading
 * carries more weight than it would the next morning.
 */
export function trend(weights, alpha = 0.25) {
  let t = null;
  let last = null;
  return weights.map((w) => {
    if (t == null) t = w.kg;
    else t += (1 - (1 - alpha) ** Math.max(1, daysBetween(last, w.date))) * (w.kg - t);
    last = w.date;
    return { id: w.id, date: w.date, kg: w.kg, note: w.note, trend: round(t, 2) };
  });
}

/** kg per week over the last `window` days, by least squares. Null until there is a week of data. */
export function weeklyRate(weights, today, window = 28) {
  const pts = weights.filter((w) => w.date <= today && daysBetween(w.date, today) <= window);
  if (pts.length < 3 || daysBetween(pts[0].date, pts.at(-1).date) < 7) return null;
  const xs = pts.map((p) => dayNumber(p.date));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = pts.reduce((a, p) => a + p.kg, 0) / pts.length;
  let num = 0;
  let den = 0;
  pts.forEach((p, i) => { num += (xs[i] - mx) * (p.kg - my); den += (xs[i] - mx) ** 2; });
  return den ? round((num / den) * 7, 3) : null;
}

/** Epley estimate of a one-rep max. Above 12 reps the estimate stops meaning much, so it is not made. */
export function e1rm(kg, reps) {
  if (!(kg > 0) || !(reps > 0) || reps > 12) return null;
  return round(reps === 1 ? kg : kg * (1 + reps / 30), 1);
}

/** The fewest daily calories this app will plan. */
export const lowestSafe = (sex) => ({ male: 1500, female: 1200 }[sex] ?? 1350);

export function ageOn(birthYear, today) {
  return birthYear ? Number(today.slice(0, 4)) - birthYear : null;
}

/**
 * Daily calories and macros for a goal. Holds back from anything unsafe and says so:
 * `notes` are plain sentences the screens and the agent both show.
 */
export function suggestTargets({ profile, goal, weightKg, today }) {
  const notes = [];
  const missing = [];
  const kg = weightKg ?? goal.start_kg;
  const age = ageOn(profile.birth_year, today);
  if (!kg) missing.push('weight');
  if (!profile.height_cm) missing.push('height');
  if (!age) missing.push('birth year');
  if (missing.length) return { ok: false, missing, notes };

  const bmr = 10 * kg + 6.25 * profile.height_cm - 5 * age + ({ male: 5, female: -161 }[profile.sex] ?? -78);
  const maintenance = bmr * (ACTIVITY[profile.activity] ?? ACTIVITY.light);
  const floor = lowestSafe(profile.sex);
  const m = profile.height_cm / 100;
  const healthyMin = round(18.5 * m * m, 1);

  let kcal = maintenance;
  let rate = 0;
  let realisticDate = null;
  const weeks = goal.target_date ? daysBetween(today, goal.target_date) / 7 : null;
  const dated = weeks > 0;
  const dateAt = (n) => (n <= 3650 ? addDays(today, Math.ceil(n)) : null);

  if ((goal.kind === 'lose' || goal.kind === 'gain') && goal.target_kg) {
    const change = goal.target_kg - kg;
    const wanted = dated ? change / weeks : Math.sign(change) * kg * 0.005;
    if (goal.kind === 'lose' && change < 0) {
      // Only the birth year is known, so someone turning 18 this year may still be 17.
      if (age <= 18) {
        notes.push('You may be under 18, so this keeps you at maintenance calories. Please plan weight loss with a doctor.');
      } else if (goal.target_kg < healthyMin) {
        notes.push(`That target is under the healthy range for your height, which starts at about ${weightText(healthyMin)}. This keeps you at maintenance calories; talk to a doctor before going lower.`);
      } else {
        const limit = Math.min(kg * 0.01, (maintenance * 0.25 * 7) / KCAL_PER_KG, (Math.max(0, maintenance - floor) * 7) / KCAL_PER_KG);
        rate = -Math.min(-wanted, limit);
        if (limit >= 0.05 && dated && -wanted > limit + 0.005) {
          realisticDate = dateAt((-change / limit) * 7);
          notes.push(`Your date needs ${weightText(-wanted, 2)} a week. About ${weightText(limit, 2)} is the most this will plan for.`);
        } else if (limit < 0.05) {
          notes.push('Your maintenance calories are already close to the lowest safe intake, so this holds you there. Moving more is the better lever.');
        }
      }
    } else if (goal.kind === 'gain' && change > 0) {
      const limit = kg * 0.005;
      rate = Math.min(wanted, limit);
      if (dated && wanted > limit + 0.005) {
        realisticDate = dateAt((change / limit) * 7);
        notes.push(`Your date needs ${weightText(wanted, 2)} a week. Past about ${weightText(limit, 2)} a week, most of the gain is fat.`);
      }
    }
    kcal = maintenance + (rate * KCAL_PER_KG) / 7;
  } else if (goal.kind === 'strength') {
    kcal = maintenance * 1.05;
  }

  // Small, older people can have maintenance calories under the lowest safe intake. Nobody is planned below it.
  kcal = Math.max(floor, Math.round(kcal / 10) * 10);
  // Protein and fat follow body weight, but only up to a BMI of 30: past that they would use up all the calories.
  const reference = Math.min(goal.kind === 'lose' && goal.target_kg ? Math.max(goal.target_kg, healthyMin) : kg, 30 * m * m);
  const protein = Math.round(reference * { lose: 2, gain: 1.8, strength: 1.8, maintain: 1.6 }[goal.kind] / 5) * 5;
  const fat = Math.round(Math.max(kcal * 0.28 / 9, reference * 0.6) / 5) * 5;
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4 / 5) * 5);
  return { ok: true, kcal, protein, carbs, fat, maintenance: Math.round(maintenance / 10) * 10, rate: round(rate, 2), realisticDate, notes, missing };
}

/**
 * Where the goal stands today.
 * weights: ascending. lift: best estimated max for the goal lift, or null.
 * weeksHit: for "maintain", booleans for the last ten weeks, oldest first. The last one is this week;
 * weekOpen says there are still enough days left in it, so then the week before decides.
 */
export function goalStatus({ goal, weights, today, lift = null, weeksHit = [], weekOpen = false }) {
  if (!goal) return null;
  const smooth = trend(weights);
  const now = smooth.at(-1)?.trend ?? null;
  const rate = weeklyRate(weights, today);
  const daysLeft = goal.target_date ? daysBetween(today, goal.target_date) : null;
  const out = { kind: goal.kind, unit: 'kg', start: null, now: null, target: null, fraction: 0, plates: 0, rate, daysLeft, projectedDate: null, state: 'no-data' };

  if (goal.kind === 'maintain') {
    const hit = weeksHit.filter(Boolean).length;
    Object.assign(out, { unit: 'weeks', start: 0, now: hit, target: weeksHit.length || 10, weeks: weeksHit, plates: hit, fraction: weeksHit.length ? hit / weeksHit.length : 0 });
    const good = weeksHit.at(-1) || (weekOpen && weeksHit.at(-2) !== false);
    out.state = !weeksHit.length ? 'no-data' : good ? 'on-track' : 'behind';
    out.weightNow = now;
    return out;
  }

  const strength = goal.kind === 'strength';
  const start = strength ? goal.lift_start_kg : goal.start_kg;
  const target = strength ? goal.lift_target_kg : goal.target_kg;
  const current = strength ? lift : now;
  Object.assign(out, { start, target, now: round(current, 2) });
  if (start == null || target == null || current == null) return out;

  const span = target - start;
  // The kind says which way is forward: a corrected start can already be past the target.
  const direction = goal.kind === 'lose' ? -1 : 1;
  out.fraction = span * direction > 0 ? clamp((current - start) / span, 0, 1) : 0;
  out.plates = Math.floor(out.fraction * 10 + 1e-9);
  out.changed = round(current - start, 2);
  // Judged to 0.1, so a target isn't missed by a few grams. Shown from 0.01, so it comes out the same on every screen.
  const left = Math.max(0, (target - current) * direction);
  const toGo = round(left, 1);
  out.remaining = toGo && round(left, 2);
  if (toGo === 0) { out.state = 'reached'; out.fraction = 1; out.plates = 10; return out; }
  if (daysLeft != null && daysLeft < 0) { out.state = 'past-date'; return out; }

  // Judge the pace since the goal began. In its first week the weeks before can show a date, but not that it stalled.
  const since = weeklyRate(weights.filter((w) => w.date >= goal.start_date), today);
  const tooSoon = !strength && since == null;
  let perWeek = since ?? rate;
  if (strength) {
    const weeks = daysBetween(goal.start_date, today) / 7;
    perWeek = weeks >= 2 ? (current - start) / weeks : null;
  }
  if (perWeek == null) { out.state = 'no-data'; return out; }
  if (tooSoon && perWeek * direction <= 0.02) { out.state = 'no-data'; return out; }
  if (perWeek * direction <= 0.02) { out.state = 'stalled'; return out; }
  const daysNeeded = Math.ceil((toGo / Math.abs(perWeek)) * 7);
  if (daysNeeded <= 3650) out.projectedDate = addDays(today, daysNeeded);
  if (daysLeft == null) out.state = 'on-track';
  else {
    const slack = daysLeft - daysNeeded;
    out.slackDays = slack;
    out.state = slack >= 5 ? 'ahead' : slack >= -5 ? 'on-track' : 'behind';
  }
  return out;
}

/** Best estimated max per day for each exercise, from workouts in ascending order. */
export function liftHistory(workouts) {
  const by = new Map();
  for (const w of workouts) {
    for (const ex of w.exercises) {
      let best = null;
      for (const s of ex.sets) {
        const est = e1rm(s.kg, s.reps);
        if (est && (!best || est > best.est)) best = { date: w.date, est, kg: s.kg, reps: s.reps };
      }
      if (!best) continue;
      const key = ex.name.trim().toLowerCase();
      if (!by.has(key)) by.set(key, { name: ex.name.trim(), points: [] });
      const { points } = by.get(key);
      if (points.at(-1)?.date !== w.date) points.push(best);
      else if (best.est > points.at(-1).est) points[points.length - 1] = best;
    }
  }
  return [...by.values()].map((l) => {
    const best = l.points.reduce((a, b) => (b.est > a.est ? b : a));
    return { ...l, best, latest: l.points.at(-1), first: l.points[0] };
  });
}

export const volume = (workout) => Math.round(workout.exercises.reduce((sum, ex) => sum + ex.sets.reduce((s, x) => s + (x.kg || 0) * (x.reps || 0), 0), 0));
