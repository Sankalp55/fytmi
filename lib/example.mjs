// Twelve weeks of made-up data, for looking around. It lives in its own folder and never mixes with yours.
import { copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, weekStart, round } from './goal.mjs';

export const PICTURES = join(dirname(fileURLToPath(import.meta.url)), 'example-photos');
const PHOTOS = [['front-1', 'front', -43], ['side-1', 'side', -43], ['front-2', 'front', -22], ['front-3', 'front', -2], ['side-2', 'side', -2]];

/** Repeatable "random" numbers, so the example looks the same every time. */
function dice(seed) {
  let a = seed;
  return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
}

const MEALS = {
  breakfast: [['3 eggs, 2 slices of toast', 430, 26, 32, 21], ['Oats with milk and banana', 410, 16, 68, 9], ['Paneer paratha, curd', 480, 21, 52, 20]],
  lunch: [['2 rotis, dal, salad', 520, 24, 78, 11], ['Chicken rice bowl', 640, 46, 72, 16], ['Rajma, rice, curd', 610, 26, 98, 11]],
  dinner: [['Grilled chicken, 2 rotis, sabzi', 590, 48, 52, 19], ['Paneer bhurji, 2 rotis', 610, 34, 50, 28], ['Fish curry, rice', 560, 40, 62, 15]],
  snack: [['Whey shake with milk', 230, 32, 14, 5], ['Curd with almonds', 210, 12, 12, 13], ['Apple, peanut butter', 220, 6, 27, 11]],
};
const SPLIT = [
  { name: 'Push day', lifts: [['Bench press', 60, 1.1, 8], ['Overhead press', 35, 0.5, 10], ['Dips', 0, 0, 12]] },
  { name: 'Pull day', lifts: [['Deadlift', 95, 2.1, 5], ['Barbell row', 55, 0.9, 8], ['Lat pulldown', 50, 0.8, 10]] },
  { name: 'Leg day', lifts: [['Back squat', 80, 1.8, 6], ['Romanian deadlift', 70, 1.2, 8], ['Calf raise', 60, 0.5, 15]] },
];

/** Copies a picture into the log's own folder. Online the pictures stay where they are: see lib/online/person.mjs. */
const copyPicture = (store, file, about) => store.addPhoto(about, (full, small) => {
  copyFileSync(join(PICTURES, `${file}.jpg`), full);
  copyFileSync(join(PICTURES, `${file}-small.jpg`), small);
});

export function fillExample(store, place = copyPicture) {
  if (store.goal()) return;
  const rnd = dice(41);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const today = store.today;
  const start = addDays(today, -43);
  const first = addDays(weekStart(today), -77);
  store.tx(() => {
    store.setSetting('made', today);
    store.setSetting('profile', { name: 'Sam', sex: 'male', birth_year: Number(today.slice(0, 4)) - 29, height_cm: 178, activity: 'moderate', units: 'metric' });
    let kg = 85.2;
    for (let d = first; d <= today; d = addDays(d, 1)) {
      const week = Math.floor((Date.parse(d) - Date.parse(first)) / 604800000);
      const weekday = (Date.parse(d) / 86400000 + 3) % 7;
      const onPlan = d >= start;
      kg += onPlan ? -0.083 : 0.004;
      const early = d === today;
      if (rnd() > 0.18 || early) store.insert('weights', { date: d, kg: round(kg + (rnd() - 0.5) * 0.9, 1), note: null });
      if (rnd() > (onPlan ? 0.08 : 0.5) || early) {
        for (const slot of early ? ['breakfast', 'lunch'] : ['breakfast', 'lunch', 'dinner', 'snack']) {
          const any = pick(MEALS[slot]);
          // Today's breakfast is the one in the example conversation.
          const [name, kcal, protein, carbs, fat] = early && slot === 'breakfast' ? MEALS.breakfast[0] : any;
          store.insert('meals', { date: d, slot, name, kcal, protein, carbs, fat, estimated: 1 });
          if (slot === 'snack' && rnd() > 0.45) { const m = MEALS.snack[0]; store.insert('meals', { date: d, slot, name: m[0], kcal: m[1], protein: m[2], carbs: m[3], fat: m[4], estimated: 1 }); }
        }
        store.insert('water', { date: d, ml: early ? 1000 : 1500 + Math.floor(rnd() * 6) * 250 });
      }
      const slotIndex = [0, 2, 4].indexOf(weekday);
      if (slotIndex >= 0 && rnd() > 0.1) {
        const s = SPLIT[slotIndex];
        const exercises = s.lifts.map(([name, base, step, reps]) => ({ name, sets: Array.from({ length: 3 }, (_, i) => ({ reps: Math.max(3, reps - (i === 2 && rnd() > 0.5 ? 1 : 0)), ...(base ? { kg: Math.round((base + step * week) / 2.5) * 2.5 } : {}) })) }));
        store.insert('workouts', { date: d, name: s.name, minutes: 45 + Math.floor(rnd() * 5) * 5, effort: 6 + Math.floor(rnd() * 3), note: null, exercises: JSON.stringify(exercises) });
      } else if (weekday === 5 && rnd() > 0.35) {
        const km = round(4 + week * 0.2 + rnd(), 1);
        store.insert('workouts', { date: d, name: 'Morning run', minutes: Math.round(km * 5.9), effort: 5, note: null, exercises: JSON.stringify([{ name: 'Run', sets: [{ km, minutes: Math.round(km * 5.9) }] }]) });
      }
      if (weekday === 6 && week % 2 === 0) store.insert('measurements', { date: d, waist: round(92 - Math.max(0, week - 4) * 0.55, 1), chest: 101, hips: round(100 - week * 0.15, 1), arm: round(34.5 + week * 0.08, 1), thigh: 58, body_fat: null });
    }
    const startKg = store.weights('0000', start).at(-1).kg;
    const goal = { kind: 'lose', start_date: start, target_date: addDays(today, 78), start_kg: startKg, target_kg: 76, workouts_per_week: 4, why: 'Hike Kedarkantha in spring without gasping', own_targets: 0, active: 1 };
    store.insert('goals', goal);
    store.refreshTargets();
    for (const [topic, text] of [['health', 'Left shoulder gets sore with a wide grip'], ['food', 'Doesn’t eat beef'], ['food', 'Skips breakfast when working early'], ['training', 'Trains at 7 in the evening'], ['training', 'Has a full gym nearby and dumbbells at home'], ['life', 'Desk job, sits most of the day']]) store.insert('facts', { topic, text, date: start });
    store.insert('messages', { role: 'user', text: 'breakfast was 3 eggs and toast', at: new Date(store.now() - 3600000).toISOString(), turn: null, photo_id: null });
    store.insert('messages', { role: 'agent', text: `That was 26 g of protein. You need ${store.goal().protein} g a day, so ${store.goal().protein - 26} g to go.`, at: new Date(store.now() - 3595000).toISOString(), turn: null, photo_id: null });
    for (const [file, pose, days] of PHOTOS) place(store, file, { date: addDays(today, days), pose, w: 820, h: 1100 });
  });
}
