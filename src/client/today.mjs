import { beijingMidnight, DAY_MS, cycleStart, REPEAT_MS } from '../shared/recurrence.mjs';
import { executionAt } from '../shared/execution.mjs';

/** A read-only projection of the Host snapshot. Never change completion or advance persisted cycles here. */
export function projectToday(tasks, now) {
  const start = beijingMidnight(now), end = start + DAY_MS;
  const timed = [], flexible = [], overdue = [], staleCycleIds = new Set();
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index];
    if (task.cycle) {
      const cycleEnd = cycleStart(task) + REPEAT_MS[task.repeat];
      const stale = now >= cycleEnd;
      if (stale) staleCycleIds.add(task.id);
      if (task.execution?.mode === 'free') flexible.push(task);
      else if (!stale) {
        const time = Date.parse(executionAt(task));
        if (time >= start && time < end) timed.push({ task, time, index });
      }
    } else if (task.dueAt) {
      const time = Date.parse(task.dueAt);
      if (time >= start && time < end) timed.push({ task, time, index });
      else if (time < start && !task.completed) overdue.push({ task, time, index });
    }
  }
  const byTime = (a, b) => a.time - b.time || a.index - b.index;
  return { today: [...timed.sort(byTime).map(row => row.task), ...flexible], overdue: overdue.sort(byTime).map(row => row.task), staleCycleIds };
}

/** One active-page timer: update clock each minute and exactly at Beijing midnight; refresh Host only on day change. */
export function createTodayClock({ onTick, onDayChange, clock = { now: () => Date.now(), setTimeout: (fn, delay) => globalThis.setTimeout(fn, delay), clearTimeout: id => globalThis.clearTimeout(id) } }) {
  let stopped = false, timer, day = beijingMidnight(clock.now());
  function tick(notify) {
    if (stopped) return;
    clock.clearTimeout(timer);
    const now = clock.now(), nextDay = beijingMidnight(now);
    onTick(now);
    if (day !== nextDay) { day = nextDay; if (notify) onDayChange(); }
    timer = clock.setTimeout(() => tick(true), Math.max(1, Math.min(60000, nextDay + DAY_MS - now)));
  }
  tick(false);
  return { wake: () => tick(false), stop() { stopped = true; clock.clearTimeout(timer); } };
}
