import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../lib/goal.mjs';

const TODAY = '2026-12-29';
const day = (n) => G.addDays(TODAY, n);
/** One weigh-in a day from `from` days ago to today, `perDay` kg apart, ending at `end`. */
const line = (from, end, perDay) => Array.from({ length: from + 1 }, (_, i) => ({ id: i + 1, date: day(i - from), kg: end - perDay * (from - i), note: null }));

describe('dates', () => {
  test('only real calendar days count', () => {
    for (const d of ['2026-12-29', '2024-02-29', '2000-02-29', '1999-01-01']) assert.equal(G.isDate(d), true, d);
    for (const d of ['2026-02-30', '2026-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-1', '29-12-2026', '2026-12-29T00:00', ' 2026-12-29', '', null, undefined, 20261229, NaN, {}, ['2026-12-29']]) assert.equal(G.isDate(d), false, String(d));
  });
  test('adding days crosses months, years and leap days', () => {
    assert.equal(G.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(G.addDays('2024-02-28', 1), '2024-02-29');
    assert.equal(G.addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(G.daysBetween('2026-01-01', '2027-01-01'), 365);
    assert.equal(G.daysBetween('2026-03-28', '2026-03-30'), 2, 'the clock change in spring is not a missing day');
  });
  test('weeks start on Monday', () => {
    assert.equal(G.weekStart('2026-12-28'), '2026-12-28');
    assert.equal(G.weekStart('2027-01-03'), '2026-12-28', 'Sunday belongs to the week before');
    assert.equal(G.weekStart('2027-01-01'), '2026-12-28');
  });
  test('the local day is the one on the wall', () => {
    assert.equal(G.localDate(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
    assert.equal(G.localDate(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  });
});

describe('trend', () => {
  test('starts at the first weigh-in and moves a quarter of the way each day', () => {
    assert.deepEqual(G.trend([{ date: day(0), kg: 80 }, { date: day(1), kg: 82 }]).map((r) => r.trend), [80, 80.5]);
  });
  test('a gap gives the new reading the weight of all the days missed', () => {
    const after = (gap) => G.trend([{ date: day(0), kg: 80 }, { date: day(gap), kg: 82 }]).at(-1).trend;
    // Weighing 82 every day of the gap has to end in the same place as weighing once at the end of it.
    for (const gap of [1, 2, 7, 30]) {
      const daily = G.trend([{ date: day(0), kg: 80 }, ...Array.from({ length: gap }, (_, i) => ({ date: day(i + 1), kg: 82 }))]).at(-1).trend;
      assert.ok(Math.abs(after(gap) - daily) < 0.011, `${gap} days`);
    }
    assert.ok(after(1) < after(3) && after(3) < after(10));
    assert.ok(Math.abs(after(60) - 82) < 0.01, 'after two months the old number no longer matters');
  });
  test('stays inside the readings, and a flat weight has a flat trend', () => {
    const noisy = [80, 81.4, 79.2, 80.6, 78.9, 82, 80].map((kg, i) => ({ date: day(i * 2), kg }));
    for (const r of G.trend(noisy)) assert.ok(r.trend >= 78.9 && r.trend <= 82);
    assert.ok(G.trend(line(20, 75, 0)).every((r) => r.trend === 75));
    assert.deepEqual(G.trend([]), []);
  });
  test('keeps the id and note of every weigh-in, and leaves the input alone', () => {
    const rows = [{ id: 7, date: day(-1), kg: 80, note: 'after a run' }, { id: 9, date: day(0), kg: 80, note: null }];
    const copy = structuredClone(rows);
    assert.deepEqual(G.trend(rows), [{ id: 7, date: day(-1), kg: 80, note: 'after a run', trend: 80 }, { id: 9, date: day(0), kg: 80, note: null, trend: 80 }]);
    assert.deepEqual(rows, copy);
  });
});

describe('weekly rate', () => {
  test('is exact on a straight line, with or without gaps', () => {
    const all = line(28, 80, -0.1);
    assert.equal(G.weeklyRate(all, TODAY), -0.7);
    assert.equal(G.weeklyRate(all.filter((_, i) => [0, 3, 4, 11, 26].includes(i)), TODAY), -0.7);
    assert.equal(G.weeklyRate(line(20, 60, 0.05), TODAY), 0.35);
    assert.equal(G.weeklyRate(line(20, 60, 0), TODAY), 0);
  });
  test('needs three weigh-ins that span a week', () => {
    assert.equal(G.weeklyRate([], TODAY), null);
    assert.equal(G.weeklyRate(line(6, 80, -0.1), TODAY), null, 'six days is not a week');
    assert.equal(G.weeklyRate([{ date: day(-20), kg: 82 }, { date: day(0), kg: 80 }], TODAY), null, 'two points');
    assert.notEqual(G.weeklyRate(line(7, 80, -0.1), TODAY), null);
  });
  test('looks at the last four weeks only, and never at the future', () => {
    const old = Array.from({ length: 30 }, (_, i) => ({ date: day(-60 + i), kg: 100 }));
    assert.equal(G.weeklyRate([...old, ...line(28, 80, -0.1)], TODAY), -0.7);
    assert.equal(G.weeklyRate([...line(28, 80, -0.1), { date: day(1), kg: 200 }], TODAY), -0.7);
    assert.equal(G.weeklyRate(old, TODAY), null, 'nothing recent');
  });
});

describe('strength numbers', () => {
  test('estimated max', () => {
    assert.equal(G.e1rm(100, 1), 100);
    assert.equal(G.e1rm(90, 10), 120);
    for (const [kg, reps] of [[0, 5], [60, 0], [60, 13], [-60, 5], [60, -1], [null, 5], [60, null], [NaN, 5], [undefined, undefined]]) assert.equal(G.e1rm(kg, reps), null, `${kg} x ${reps}`);
  });
  test('a lift has one point per day, the best one, whatever way it was written down', () => {
    const w = (date, ...exercises) => ({ date, exercises });
    const bench = (...sets) => ({ name: 'Bench press', sets });
    const [lift, ...others] = G.liftHistory([
      w(day(-9), bench({ kg: 60, reps: 10 }, { kg: 70, reps: 5 })),
      w(day(-2), bench({ kg: 80, reps: 3 }), { name: ' bench PRESS ', sets: [{ kg: 60, reps: 8 }] }),
      w(day(-2), bench({ kg: 75, reps: 2 })),
      w(day(-1), { name: 'Dips', sets: [{ kg: 0, reps: 10 }, { reps: 12 }] }, { name: 'Run', sets: [{ km: 5, minutes: 30 }] }),
    ]);
    assert.equal(others.length, 0, 'lifts without a load have no estimated max');
    assert.deepEqual(lift.points.map((p) => p.date), [day(-9), day(-2)]);
    assert.deepEqual(lift.latest, { date: day(-2), est: 88, kg: 80, reps: 3 });
    assert.equal(lift.best.est, 88);
    assert.equal(lift.first.date, day(-9));
    assert.equal(lift.first.est, 81.7);
  });
  test('volume adds load times reps and skips what has none', () => {
    assert.equal(G.volume({ exercises: [{ sets: [{ kg: 60, reps: 10 }, { kg: 60, reps: 8 }] }, { sets: [{ reps: 12 }, { km: 5 }] }] }), 1080);
    assert.equal(G.volume({ exercises: [] }), 0);
  });
});

/* ---- daily calories ---- */
const FLOOR = { male: 1500, female: 1200, other: 1350, null: 1350 };
const kcalOf = (t) => t.protein * 4 + t.carbs * 4 + t.fat * 9;
const person = (o = {}) => ({ sex: 'male', birth_year: 1997, height_cm: 178, activity: 'moderate', units: 'metric', ...o });
const suggest = (profile, goal, weightKg, today = TODAY) => G.suggestTargets({ profile, goal: { target_date: null, target_kg: null, start_kg: weightKg, ...goal }, weightKg, today });
const healthyMin = (cm) => 18.5 * (cm / 100) ** 2;

describe('daily calories', () => {
  test('match the Mifflin-St Jeor numbers worked out by hand', () => {
    // Man, 80 kg, 178 cm, 29: 800 + 1112.5 - 145 + 5 = 1772.5 at rest, 2747 with moderate activity.
    assert.equal(suggest(person(), { kind: 'maintain' }, 80).maintenance, 2750);
    // Woman, 60 kg, 165 cm, 40: 600 + 1031.25 - 200 - 161 = 1270.25 at rest, 1747 with light activity.
    assert.equal(suggest(person({ sex: 'female', birth_year: 1986, height_cm: 165, activity: 'light' }), { kind: 'maintain' }, 60).maintenance, 1750);
  });
  test('a reachable date sets the pace', () => {
    const t = suggest(person(), { kind: 'lose', target_kg: 75, target_date: day(70) }, 80);
    assert.equal(t.rate, -0.5);
    assert.equal(t.maintenance - t.kcal, 550);
    assert.equal(t.realisticDate, null);
    assert.deepEqual(t.notes, []);
    const up = suggest(person(), { kind: 'gain', target_kg: 82, target_date: day(70) }, 80);
    assert.equal(up.rate, 0.2);
    assert.equal(up.kcal - up.maintenance, 220);
  });
  test('an impossible date is slowed down, said out loud, and given a date that works', () => {
    for (const goal of [{ kind: 'lose', target_kg: 70 }, { kind: 'gain', target_kg: 90 }]) {
      const t = suggest(person(), { ...goal, target_date: day(1) }, 80);
      assert.equal(t.notes.length, 1);
      assert.match(t.notes[0], /kg a week/);
      assert.ok(Math.abs(t.rate) <= 0.8);
      const weeks = G.daysBetween(TODAY, t.realisticDate) / 7;
      assert.ok(Math.abs(weeks * Math.abs(t.rate) - 10) < 0.3, 'the suggested date fits the suggested pace');
      const again = suggest(person(), { ...goal, target_date: t.realisticDate }, 80);
      assert.deepEqual(again.notes, [], 'and choosing it settles the matter');
    }
  });
  test('without a date it never complains about one', () => {
    for (const sex of ['male', 'female', 'other', null]) for (const kg of [52, 58, 70, 95]) for (const birth_year of [1950, 1975, 2000]) for (const activity of ['low', 'light', 'high']) {
      for (const target_date of [null, day(-3), TODAY]) {
        const t = suggest(person({ sex, birth_year, activity, height_cm: 160 }), { kind: 'lose', target_kg: 49, target_date }, kg);
        assert.ok(!t.notes.some((n) => /Your date/.test(n)), `${sex} ${kg} ${birth_year} ${activity} ${target_date}: ${t.notes}`);
        assert.equal(t.realisticDate, null);
      }
    }
  });
  test('someone under 18 is never put in a deficit', () => {
    for (const birth_year of [2009, 2012, 2016]) {
      const t = suggest(person({ birth_year }), { kind: 'lose', target_kg: 65, target_date: day(60) }, 80);
      assert.ok(t.kcal >= t.maintenance, String(birth_year));
      assert.equal(t.rate, 0);
      assert.match(t.notes.join(' '), /under 18/);
    }
    assert.ok(suggest(person({ birth_year: 1990 }), { kind: 'lose', target_kg: 65 }, 80).rate < 0);
  });
  test('a target under the healthy range is not planned for', () => {
    const t = suggest(person({ sex: 'female', height_cm: 170 }), { kind: 'lose', target_kg: 50, target_date: day(60) }, 60);
    assert.ok(t.kcal >= t.maintenance);
    assert.equal(t.rate, 0);
    assert.match(t.notes.join(' '), /53\.5 kg/);
    assert.deepEqual(suggest(person({ sex: 'female', height_cm: 170 }), { kind: 'lose', target_kg: 53.5 }, 60).notes, []);
  });
  test('says what is missing instead of guessing', () => {
    const g = { kind: 'lose', target_kg: 70 };
    assert.deepEqual(suggest(person({ height_cm: null }), g, 80), { ok: false, missing: ['height'], notes: [] });
    assert.deepEqual(suggest(person({ birth_year: null }), g, 80).missing, ['birth year']);
    assert.deepEqual(suggest(person({ height_cm: null, birth_year: null }), { ...g, start_kg: null }, null).missing, ['weight', 'height', 'birth year']);
    assert.equal(suggest(person({ sex: null, activity: null }), g, 80).ok, true, 'sex and activity have a middle value');
  });
  test('reaching the target puts you back at maintenance', () => {
    for (const kg of [70, 69]) { const t = suggest(person(), { kind: 'lose', target_kg: 70, target_date: day(30) }, kg); assert.equal(t.kcal, t.maintenance); assert.equal(t.rate, 0); }
    const t = suggest(person(), { kind: 'gain', target_kg: 80, target_date: day(30) }, 81);
    assert.equal(t.kcal, t.maintenance);
  });
  test('strength eats a little over maintenance, gaining more so', () => {
    const base = suggest(person(), { kind: 'maintain' }, 80);
    assert.equal(base.kcal, base.maintenance);
    const strong = suggest(person(), { kind: 'strength', lift_target_kg: 120 }, 80);
    assert.ok(strong.kcal > base.kcal && strong.kcal < base.kcal * 1.1);
    assert.ok(suggest(person(), { kind: 'gain', target_kg: 90 }, 80).kcal > strong.kcal);
  });
  test('weight is in kg, also for someone who uses feet and inches', () => {
    const t = suggest(person({ units: 'imperial' }), { kind: 'lose', target_kg: 70, target_date: day(14) }, 80);
    assert.match(t.notes[0], /5 kg a week/);
    assert.match(suggest(person({ units: 'imperial', height_cm: 170 }), { kind: 'lose', target_kg: 45 }, 60).notes[0], /53\.5 kg/);
    const gain = suggest(person({ units: 'imperial' }), { kind: 'gain', target_kg: 90, target_date: day(14) }, 80);
    assert.match(gain.notes[0], /kg/);
    assert.doesNotMatch([...t.notes, ...gain.notes].join(), /lb/);
  });

  test('is safe and adds up for every kind of person', () => {
    let checked = 0;
    for (const sex of ['male', 'female', 'other', null]) for (const birth_year of [2010, 2006, 1996, 1976, 1946, 1931]) for (const height_cm of [145, 160, 175, 200])
      for (const kg of [42, 55, 70, 90, 130, 190]) for (const activity of Object.keys(G.ACTIVITY)) for (const goal of [
        { kind: 'maintain' }, { kind: 'strength' }, { kind: 'gain', target_kg: kg + 6, target_date: day(20) }, { kind: 'gain', target_kg: kg + 1 },
        { kind: 'lose', target_kg: kg - 2 }, { kind: 'lose', target_kg: kg * 0.8, target_date: day(30) }, { kind: 'lose', target_kg: kg * 0.95, target_date: day(300) }]) {
        const t = suggest(person({ sex, birth_year, height_cm, activity }), goal, kg);
        const who = JSON.stringify({ sex, birth_year, height_cm, kg, activity, ...goal, got: t });
        checked += 1;
        assert.equal(t.ok, true, who);
        for (const k of ['kcal', 'protein', 'carbs', 'fat', 'maintenance']) assert.ok(Number.isInteger(t[k]) && t[k] >= 0, `${k}: ${who}`);
        assert.ok(t.kcal >= FLOOR[sex], `under the lowest safe intake: ${who}`);
        assert.ok(Math.abs(kcalOf(t) - t.kcal) <= 15, `macros come to ${kcalOf(t)}: ${who}`);
        assert.ok(t.protein >= 40 && t.fat >= 25, who);
        if (goal.kind === 'lose') {
          assert.ok(t.rate <= 0 && -t.rate <= kg * 0.01 + 0.005, `too fast: ${who}`);
          assert.ok(t.maintenance - t.kcal <= t.maintenance * 0.25 + 10, `too little food: ${who}`);
          if (2026 - birth_year < 18 || goal.target_kg < healthyMin(height_cm) - 0.05) assert.ok(t.kcal >= t.maintenance && t.rate === 0, who);
        } else assert.ok(t.rate >= 0 && t.rate <= kg * 0.005 + 0.005, who);
        for (const n of t.notes) assert.doesNotMatch(n, /NaN|null|undefined|Infinity|About 0 kg/, who);
        if (t.realisticDate) assert.ok(G.isDate(t.realisticDate) && t.realisticDate > goal.target_date && G.daysBetween(TODAY, t.realisticDate) <= 3650, who);
      }
    assert.ok(checked > 10000);
  });
});

/* ---- where the goal stands ---- */
const weightGoal = (o) => ({ kind: 'lose', start_date: day(-28), start_kg: 82.8, target_kg: 75, target_date: null, workouts_per_week: 3, ...o });
const status = (goal, weights, o = {}) => G.goalStatus({ goal, weights, today: TODAY, ...o });

describe('goal status, weight', () => {
  const losing = line(28, 80, -0.1); // 82.8 down to 80, 0.7 kg a week
  test('there is none without a goal', () => assert.equal(G.goalStatus({ goal: null, weights: [], today: TODAY }), null));
  test('no weigh-ins, or not enough of them', () => {
    const none = status(weightGoal(), []);
    assert.deepEqual([none.state, none.now, none.fraction, none.plates, none.projectedDate], ['no-data', null, 0, 0, null]);
    assert.deepEqual([none.start, none.target], [82.8, 75]);
    assert.equal(status(weightGoal({ start_date: day(-3) }), line(3, 82, -0.1)).state, 'no-data');
  });
  test('projects the date the target is reached', () => {
    // 5 kg to go at 0.7 kg a week is 50 days; the trend runs about three days behind the scale.
    const s = status(weightGoal(), losing);
    assert.equal(s.state, 'on-track');
    const off = G.daysBetween(TODAY, s.projectedDate) - 50;
    assert.ok(off >= 0 && off <= 4, s.projectedDate);
    assert.equal(s.rate, -0.7);
    assert.equal(s.daysLeft, null);
  });
  test('ahead, on track and behind depend on the date', () => {
    const at = (n) => status(weightGoal({ target_date: day(n) }), losing);
    assert.equal(at(90).state, 'ahead');
    assert.equal(at(53).state, 'on-track');
    assert.equal(at(20).state, 'behind');
    assert.ok(at(90).slackDays > 0 && at(20).slackDays < 0);
    assert.equal(at(90).daysLeft, 90);
    assert.equal(at(0).state, 'behind', 'the last day is not past the date yet');
    assert.equal(at(-1).state, 'past-date');
  });
  test('stalled when flat or going the wrong way', () => {
    assert.equal(status(weightGoal(), line(28, 82, 0)).state, 'stalled');
    assert.equal(status(weightGoal(), line(28, 85, 0.1)).state, 'stalled');
    assert.equal(status(weightGoal({ kind: 'gain', start_kg: 70, target_kg: 75 }), line(28, 70, -0.05)).state, 'stalled');
    assert.equal(status(weightGoal(), line(28, 85, 0.1)).fraction, 0, 'going backwards is never negative');
  });
  test('a goal set today can’t have stalled already', () => {
    assert.equal(status(weightGoal({ start_date: TODAY, start_kg: 80 }), line(28, 80, 0)).state, 'no-data');
    assert.equal(status(weightGoal({ start_date: day(-3), start_kg: 80 }), line(28, 80, 0.1)).state, 'no-data');
  });
  test('what happened before the goal doesn’t hide progress since', () => {
    const bulk = Array.from({ length: 18 }, (_, i) => ({ date: day(i - 28), kg: 78 + i * 0.12 }));
    const cut = Array.from({ length: 11 }, (_, i) => ({ date: day(i - 10), kg: 80 - i * 0.12 }));
    const s = status(weightGoal({ start_date: day(-10), start_kg: 80 }), [...bulk, ...cut]);
    assert.equal(s.state, 'on-track');
  });
  test('reached, and the bar is full', () => {
    const s = status(weightGoal({ target_kg: 81 }), losing);
    assert.deepEqual([s.state, s.fraction, s.plates, s.remaining], ['reached', 1, 10, 0]);
    assert.equal(status(weightGoal({ target_kg: 81, target_date: day(-5) }), losing).state, 'reached', 'even after the date');
    assert.equal(status(weightGoal({ kind: 'gain', start_kg: 70, target_kg: 72 }), line(28, 73, 0.1)).state, 'reached');
  });
  test('a target said in pounds counts when you hit it', () => {
    // 172 lb is 78.0179 kg and is stored as 78.02.
    assert.equal(status(weightGoal({ target_kg: 172 * 0.45359237 }), line(28, 78.02, 0)).state, 'reached');
    const s = status(weightGoal({ target_kg: 80 }), line(28, 80.04, 0));
    assert.ok(s.remaining > 0 || s.state === 'reached', 'never “0 kg to go” without being there');
  });
  test('how far along, in tenths', () => {
    const s = status(weightGoal({ start_kg: 84, target_kg: 76 }), line(28, 80, 0));
    assert.deepEqual([s.fraction, s.plates, s.changed, s.remaining, s.now], [0.5, 5, -4, 4, 80]);
    const up = status(weightGoal({ kind: 'gain', start_kg: 70, target_kg: 80 }), line(28, 73, 0));
    assert.deepEqual([up.fraction, up.plates, up.changed, up.remaining], [0.3, 3, 3, 7]);
  });
  test('a finish date decades away is not shown', () => {
    const s = status(weightGoal({ start_kg: 140, target_kg: 70 }), line(28, 138, -0.005));
    assert.equal(s.projectedDate, null);
  });
});

describe('goal status, strength', () => {
  const g = (o) => ({ kind: 'strength', lift_name: 'Bench press', lift_start_kg: 80, lift_target_kg: 100, start_date: day(-28), target_date: null, start_kg: 75, ...o });
  test('every state', () => {
    assert.equal(status(g(), [], { lift: null }).state, 'no-data');
    assert.equal(status(g({ start_date: day(-10) }), [], { lift: 85 }).state, 'no-data', 'two weeks first');
    assert.equal(status(g(), [], { lift: 80 }).state, 'stalled');
    assert.equal(status(g(), [], { lift: 70 }).state, 'stalled');
    assert.equal(status(g(), [], { lift: 100 }).state, 'reached');
    assert.equal(status(g({ target_date: day(-1) }), [], { lift: 85 }).state, 'past-date');
    // 10 kg in 4 weeks, 10 to go: four more weeks.
    const s = status(g(), [], { lift: 90 });
    assert.deepEqual([s.state, s.projectedDate, s.fraction, s.plates, s.now], ['on-track', day(28), 0.5, 5, 90]);
    assert.equal(status(g({ target_date: day(28) }), [], { lift: 90 }).state, 'on-track');
    assert.equal(status(g({ target_date: day(60) }), [], { lift: 90 }).state, 'ahead');
    assert.equal(status(g({ target_date: day(14) }), [], { lift: 90 }).state, 'behind');
  });
  test('body weight has nothing to do with it', () => assert.equal(status(g(), line(28, 60, -0.1), { lift: 90 }).now, 90));
});

describe('goal status, keeping a habit', () => {
  const g = { kind: 'maintain', start_date: day(-28), workouts_per_week: 3, start_kg: 75, target_date: null };
  test('counts the weeks', () => {
    assert.equal(status(g, []).state, 'no-data');
    const s = status(g, [], { weeksHit: [true, false, true, true] });
    assert.deepEqual([s.state, s.now, s.target, s.fraction, s.unit], ['on-track', 3, 4, 0.75, 'weeks']);
    assert.deepEqual(s.weeks, [true, false, true, true]);
    assert.equal(status(g, [], { weeksHit: [true, false] }).state, 'behind');
  });
});

describe('found in review', () => {
  test('the kind of goal says which way is forward', () => {
    const past = weightGoal({ start_kg: 79.8, target_kg: 80 });
    assert.equal(status(past, line(28, 77, -0.05)).state, 'reached');
    const up = status(past, line(28, 83, 0.1));
    assert.deepEqual([up.state, up.plates], ['stalled', 0]);
    assert.ok(up.remaining > 2);
    assert.equal(status(weightGoal({ kind: 'gain', start_kg: 80.2, target_kg: 80 }), line(28, 81, 0)).state, 'reached');
  });
  test('keeps two decimals, so the numbers match on every screen', () => {
    const s = status(weightGoal({ start_kg: 82.84, target_kg: 75 }), line(28, 82.84, -0.05));
    assert.equal(s.now, G.round(s.now, 2));
    assert.ok(Math.abs(s.start + s.changed - s.now) < 0.011);
    assert.ok(Math.abs(s.now - s.remaining - s.target) < 0.011);
  });
  test('a few grams short still counts as reached', () => {
    const s = status(weightGoal({ start_kg: 80, target_kg: 75 }), line(28, 75.04, 0));
    assert.deepEqual([s.state, s.remaining], ['reached', 0]);
  });
});
