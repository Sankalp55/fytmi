// Says where the goal stands, in one place, so every screen uses the same sentence.
import { weight, weightNumber, number, unit, dateShort, dateFull, addDays } from './ui.js';

const days = (n) => { const a = Math.abs(n); return a < 14 ? `${a} ${a === 1 ? 'day' : 'days'}` : `${Math.round(a / 7)} weeks`; };

/** {lead, rest} for the goal. lead is bold. */
export function goalWords(goal, s, today) {
  if (goal.kind === 'maintain') {
    const target = `${goal.workouts_per_week} ${goal.workouts_per_week === 1 ? 'workout' : 'workouts'} a week`;
    if (s.state === 'no-data') return { lead: `Your goal is ${target}.`, rest: 'Each week you hit it counts.' };
    const n = s.weeks.length;
    return { lead: n === 1 ? (s.now ? 'You hit your first week.' : `This is week one of ${target}.`) : `You hit ${s.now} of the last ${n} weeks.`, rest: `Your goal is ${target}.` };
  }
  const lift = goal.kind === 'strength';
  const up = goal.kind !== 'lose';
  const what = lift ? `${goal.lift_name} at ${weight(s.target)}` : weight(s.target);
  if (s.state === 'reached') {
    return { lead: `You made it: ${what}.`, rest: s.oldCalories ? `Your daily calories are still the ones for ${up ? 'gaining' : 'losing'}. Start a new goal to change them.` : 'Set a new goal when you’re ready.' };
  }
  if (s.now == null) return { lead: `Your goal is ${what}.`, rest: lift ? `Log a set of ${goal.lift_name} to see where you stand.` : 'Log your weight to see where you stand.' };
  // Measured on the numbers shown beside it.
  const moved = (Number(weightNumber(s.now)) - Number(weightNumber(s.start))) * (up ? 1 : -1);
  const lead = moved >= 0.05 ? `${number(moved, 1)} ${unit.weight} ${up ? 'up' : 'down'}, ${weight(s.remaining)} to go.` : `${weight(s.remaining)} to go.`;
  const by = s.projectedDate && dateShort(s.projectedDate, today);
  const rest = {
    'no-data': lift ? 'After two weeks of training you’ll see a finish date here.' : 'After a week of weigh-ins you’ll see a finish date here.',
    stalled: lift ? 'Your best hasn’t moved since you started this goal.' : `Your weight isn’t moving ${up ? 'up' : 'down'} at the moment.`,
    'past-date': `Your date, ${goal.target_date && dateShort(goal.target_date, today)}, has passed. Pick a new one to keep going.`,
    ahead: `At this pace you get there around ${by}, ${days(s.slackDays ?? 0)} early.`,
    behind: by ? `At this pace you get there around ${by}, ${days(s.slackDays ?? 0)} after your date.` : 'At this pace it takes more than ten years.',
    'on-track': by ? `At this pace you get there around ${by}${goal.target_date ? ', close to your date' : ''}.` : '',
  }[s.state];
  return { lead, rest };
}
/** The number the goal is about, and its name. */
export function goalNumber(goal, s) {
  if (goal.kind === 'maintain') return { label: 'Weeks on target', value: String(s.now ?? 0), unit: `of ${s.weeks?.length || 1}` };
  return { label: goal.kind === 'strength' ? `${goal.lift_name}, estimated max` : 'Trend weight', value: s.now == null ? '–' : weightNumber(s.now), unit: unit.weight };
}
/** The two ends under the barbell. */
export function goalEnds(goal, s, today) {
  if (goal.kind === 'maintain') return s.weeks?.length >= 10 ? ['Ten weeks ago', 'This week'] : ['One plate for each week you hit', ''];
  return [`${weight(s.start)} on ${dateShort(goal.start_date, today)}`, `${weight(s.target)}${goal.target_date ? ` by ${dateShort(goal.target_date, today)}` : ''}`];
}
export const goalTitle = (g) => ({ lose: 'Lose weight', gain: 'Build muscle', strength: 'Get stronger', maintain: 'Keep training' }[g.kind]);

export const slotName = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snacks' };
export const slotNow = () => { const x = new Date().getHours(); return x < 11 ? 'breakfast' : x < 16 ? 'lunch' : x < 18 ? 'snack' : x < 23 ? 'dinner' : 'snack'; };
/** "Protein today: 78 of 150 g", or without a target what was eaten. `d` is day_so_far from the server. */
export const proteinWords = (d, today) => `Protein ${d.date === today ? 'today' : `on ${dateShort(d.date, today)}`}: ${number(d.protein_eaten_g)}${d.protein_needed_g ? ` of ${number(d.protein_needed_g)}` : ''} g`;
/** "98 g to go", "Target reached", or for a day that is over "98 g short". */
export const proteinLeft = (eaten, target, over) => { const left = Math.round(target) - Math.round(eaten); return left <= 0 ? ['Target reached', ''] : [`${number(left)} g`, over ? 'short' : 'to go']; };
/** What to tell the agent about food that has no numbers yet. */
export const foodWords = (text, { slot, date }, today) => `${!date || date === today ? '' : `On ${dateFull(date)}, `}${text}${text.trim() === 'I had' ? '' : ` for ${slot === 'snack' ? 'a snack' : slot}`}`;
export const isYesterday = (d, today) => d === addDays(today, -1);
